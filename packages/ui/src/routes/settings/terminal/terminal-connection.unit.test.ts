import assert from 'node:assert/strict'
import test from 'node:test'

import {
	createAuthenticatedTerminalSocket,
	encodeResize,
	parseServerMessage,
	type TerminalSocket,
} from './terminal-connection.ts'

class FakeSocket implements TerminalSocket {
	#listeners = new Map<string, Array<() => void>>()

	addEventListener(type: 'open' | 'error' | 'close', listener: () => void) {
		this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener])
	}

	emit(type: 'open' | 'error' | 'close') {
		for (const listener of this.#listeners.get(type) ?? []) listener()
	}
}

test('reports ticket failures without trying to construct a terminal socket', async () => {
	let disconnected = 0
	let constructed = 0
	const socket = await createAuthenticatedTerminalSocket({
		getTicket: async () => {
			throw new Error('Unauthorized')
		},
		createSocket: () => {
			constructed++
			return new FakeSocket()
		},
		isCancelled: () => false,
		onConnected: () => {},
		onDisconnected: () => disconnected++,
	})

	assert.equal(socket, undefined)
	assert.equal(constructed, 0)
	assert.equal(disconnected, 1)
})

test('reports socket open and later disconnect events', async () => {
	let connected = 0
	let disconnected = 0
	let receivedTicket = ''
	const fakeSocket = new FakeSocket()
	const socket = await createAuthenticatedTerminalSocket({
		getTicket: async () => 'single-use-ticket',
		createSocket: (ticket) => {
			receivedTicket = ticket
			return fakeSocket
		},
		isCancelled: () => false,
		onConnected: () => connected++,
		onDisconnected: () => disconnected++,
	})

	assert.equal(socket, fakeSocket)
	assert.equal(receivedTicket, 'single-use-ticket')
	fakeSocket.emit('open')
	assert.equal(connected, 1)
	fakeSocket.emit('close')
	assert.equal(disconnected, 1)
})

test('ignores a ticket that arrives after the terminal was disposed', async () => {
	let cancelled = false
	let resolveTicket: (ticket: string) => void = () => {}
	const ticket = new Promise<string>((resolve) => {
		resolveTicket = resolve
	})
	let constructed = 0
	let disconnected = 0
	const socketPromise = createAuthenticatedTerminalSocket({
		getTicket: () => ticket,
		createSocket: () => {
			constructed++
			return new FakeSocket()
		},
		isCancelled: () => cancelled,
		onConnected: () => {},
		onDisconnected: () => disconnected++,
	})

	cancelled = true
	resolveTicket('too-late')
	assert.equal(await socketPromise, undefined)
	assert.equal(constructed, 0)
	assert.equal(disconnected, 0)
})

const frame = (value: unknown) =>
	new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).buffer

test('reads what the server announces and nothing else', () => {
	assert.deepEqual(parseServerMessage(frame({type: 'ready', resize: true})), {type: 'ready', resize: true})
	// Only an explicit yes lets the terminal resize the shell
	assert.deepEqual(parseServerMessage(frame({type: 'ready'})), {type: 'ready', resize: false})
	assert.deepEqual(parseServerMessage(frame({type: 'ready', resize: 'yes'})), {type: 'ready', resize: false})
	assert.deepEqual(parseServerMessage(frame({type: 'exit', code: 0})), {type: 'exit'})
	assert.equal(parseServerMessage(frame({type: 'other'})), undefined)
	assert.equal(parseServerMessage(frame('null')), undefined)
	assert.equal(parseServerMessage(frame('not json')), undefined)
})

test('encodes a resize as the JSON the server expects', () => {
	assert.deepEqual(JSON.parse(new TextDecoder().decode(encodeResize(120, 40))), {type: 'resize', cols: 120, rows: 40})
})
