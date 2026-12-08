import {EventEmitter} from 'node:events'
import type http from 'node:http'

import {beforeEach, describe, expect, test, vi} from 'vitest'
import {WebSocket} from 'ws'

const {$, spawn} = vi.hoisted(() => ({
	$: vi.fn(),
	spawn: vi.fn(),
}))

vi.mock('execa', () => ({$}))
vi.mock('node-pty', () => ({default: {spawn}}))

import createTerminalWebSocketHandler from './terminal-socket.ts'

class TestWebSocket extends EventEmitter {
	readyState: number = WebSocket.OPEN
	send = vi.fn()
	close = vi.fn(() => {
		this.readyState = WebSocket.CLOSING
	})
}

// Shell output goes out as text frames, control messages as binary ones
function textFrames(socket: TestWebSocket) {
	return socket.send.mock.calls.filter(([, options]) => !options?.binary).map(([data]) => data)
}

function controlMessages(socket: TestWebSocket) {
	return socket.send.mock.calls.filter(([, options]) => options?.binary).map(([data]) => JSON.parse(data.toString()))
}

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((resolvePromise) => (resolve = resolvePromise))
	return {promise, resolve}
}

describe('terminal WebSocket lifecycle', () => {
	let ptyProcess: {
		onData: ReturnType<typeof vi.fn>
		onExit: ReturnType<typeof vi.fn>
		write: ReturnType<typeof vi.fn>
		resize: ReturnType<typeof vi.fn>
		kill: ReturnType<typeof vi.fn>
	}
	let onPtyData: (data: string) => void
	let onPtyExit: () => void

	beforeEach(() => {
		onPtyData = () => {}
		onPtyExit = () => {}
		ptyProcess = {
			onData: vi.fn((listener: (data: string) => void) => {
				onPtyData = listener
			}),
			onExit: vi.fn((listener: () => void) => {
				onPtyExit = listener
			}),
			write: vi.fn(),
			resize: vi.fn(),
			kill: vi.fn(),
		}
		spawn.mockReset().mockReturnValue(ptyProcess)
		$.mockReset().mockResolvedValue({stdout: 'umbrel'})
	})

	test('does not spawn a PTY after the socket disconnects during asynchronous setup', async () => {
		const manifest = deferred<{defaultShell: string}>()
		const compose = deferred<{services: {web: {container_name: string; image: string}}}>()
		const app = {
			id: 'files',
			readManifest: vi.fn(() => manifest.promise),
			readCompose: vi.fn(() => compose.promise),
		}
		const handler = createTerminalWebSocketHandler({
			umbreld: {apps: {getApp: () => app}} as never,
			logger: {error: vi.fn()} as never,
		})
		const socket = new TestWebSocket()
		const handling = handler(
			socket as unknown as WebSocket,
			{url: '/terminal?appId=files&cols=80&rows=24'} as http.IncomingMessage,
		)
		await vi.waitFor(() => expect(app.readCompose).toHaveBeenCalled())

		socket.readyState = WebSocket.CLOSED
		socket.emit('close')
		manifest.resolve({defaultShell: 'web'})
		compose.resolve({services: {web: {container_name: 'files_web_1', image: 'files'}}})
		await handling

		expect(spawn).not.toHaveBeenCalled()
	})

	test('rejects terminal input from a peer that keeps sending after revocation begins', async () => {
		const app = {
			id: 'files',
			readManifest: async () => ({defaultShell: 'web'}),
			readCompose: async () => ({services: {web: {container_name: 'files_web_1', image: 'files'}}}),
		}
		const handler = createTerminalWebSocketHandler({
			umbreld: {apps: {getApp: () => app}} as never,
			logger: {error: vi.fn()} as never,
		})
		const socket = new TestWebSocket()
		await handler(
			socket as unknown as WebSocket,
			{url: '/terminal?appId=files&cols=80&rows=24'} as http.IncomingMessage,
		)

		socket.emit('message', Buffer.from('before revocation'))
		expect(ptyProcess.write).toHaveBeenCalledTimes(1)
		expect(ptyProcess.write).toHaveBeenLastCalledWith('before revocation')
		onPtyData('visible output')
		expect(textFrames(socket)).toEqual(['visible output'])

		// Model a hostile peer that ignores a graceful close and continues sending.
		// The socket can still emit buffered frames, but none may reach the PTY.
		socket.readyState = WebSocket.CLOSING
		socket.emit('message', Buffer.from('after revocation'))
		onPtyData('late output')
		expect(ptyProcess.write).toHaveBeenCalledTimes(1)
		expect(textFrames(socket)).toEqual(['visible output'])

		socket.emit('close')
		expect(ptyProcess.kill).toHaveBeenCalledTimes(1)
	})

	async function connectedSocket(url = '/terminal?appId=files&cols=80&rows=24') {
		const app = {
			id: 'files',
			readManifest: async () => ({defaultShell: 'web'}),
			readCompose: async () => ({services: {web: {container_name: 'files_web_1', image: 'files'}}}),
		}
		const handler = createTerminalWebSocketHandler({
			umbreld: {apps: {getApp: () => app}} as never,
			logger: {error: vi.fn()} as never,
		})
		const socket = new TestWebSocket()
		await handler(socket as unknown as WebSocket, {url} as http.IncomingMessage)
		return socket
	}

	test('tells the client it can resize once the shell is attached', async () => {
		const socket = await connectedSocket()
		expect(controlMessages(socket)).toEqual([{type: 'ready', resize: true}])
		expect(textFrames(socket)).toEqual([])
	})

	test('resizes the PTY from binary control frames only', async () => {
		const socket = await connectedSocket()
		const resize = JSON.stringify({type: 'resize', cols: 120, rows: 40})

		socket.emit('message', Buffer.from(resize), true)
		expect(ptyProcess.resize).toHaveBeenCalledWith(120, 40)
		expect(ptyProcess.write).not.toHaveBeenCalled()

		// The same bytes as a text frame are keystrokes, e.g. a user pasting JSON into a shell
		socket.emit('message', Buffer.from(resize), false)
		expect(ptyProcess.resize).toHaveBeenCalledTimes(1)
		expect(ptyProcess.write).toHaveBeenCalledWith(resize)
	})

	test('survives a resize that reaches a PTY which has already closed', async () => {
		const socket = await connectedSocket()
		// node-pty closes the PTY before it reports the exit, and resizing a closed one throws
		ptyProcess.resize.mockImplementation(() => {
			throw new Error('ioctl(2) failed, EBADF')
		})
		const resize = Buffer.from(JSON.stringify({type: 'resize', cols: 120, rows: 40}))

		expect(() => socket.emit('message', resize, true)).not.toThrow()
		expect(ptyProcess.resize).toHaveBeenCalledWith(120, 40)

		// The session carries on: input still reaches the shell and the socket stays open
		socket.emit('message', Buffer.from('ls'), false)
		expect(ptyProcess.write).toHaveBeenCalledWith('ls')
		expect(socket.close).not.toHaveBeenCalled()
	})

	test('ignores malformed or out-of-range control frames', async () => {
		const socket = await connectedSocket()
		const frames = [
			'not json',
			JSON.stringify({type: 'input', data: 'x'}),
			JSON.stringify({type: 'resize', cols: 0, rows: 24}),
			JSON.stringify({type: 'resize', cols: 80, rows: 5000}),
			JSON.stringify({type: 'resize', cols: '80', rows: 24}),
			JSON.stringify({type: 'resize', cols: 80.5, rows: 24}),
		]
		for (const frame of frames) socket.emit('message', Buffer.from(frame), true)
		expect(ptyProcess.resize).not.toHaveBeenCalled()
		expect(ptyProcess.write).not.toHaveBeenCalled()
	})

	test('starts the PTY at a sane size when the requested one is missing or out of range', async () => {
		await connectedSocket('/terminal?appId=files&cols=0&rows=99999')
		expect(spawn.mock.calls[0][2]).toMatchObject({cols: 80, rows: 24})

		spawn.mockClear()
		await connectedSocket('/terminal?appId=files&cols=47&rows=42')
		expect(spawn.mock.calls[0][2]).toMatchObject({cols: 47, rows: 42})
	})

	test('says the shell exited and closes the socket', async () => {
		const socket = await connectedSocket()
		onPtyExit()

		expect(controlMessages(socket)).toEqual([{type: 'ready', resize: true}, {type: 'exit'}])
		expect(socket.close).toHaveBeenCalledTimes(1)

		// Nothing is left to receive input, or to kill once the socket has closed
		socket.readyState = WebSocket.OPEN
		socket.emit('message', Buffer.from('late keystroke'), false)
		expect(ptyProcess.write).not.toHaveBeenCalled()
		socket.emit('close')
		expect(ptyProcess.kill).not.toHaveBeenCalled()
	})
})
