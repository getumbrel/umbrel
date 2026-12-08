import type http from 'node:http'

import {$} from 'execa'
import pty, {type IPty} from 'node-pty'
import {WebSocket} from 'ws'

import type Umbreld from '../../index.ts'
import type createLogger from '../utilities/logger.ts'

const DEFAULT_SHELL_CONTAINERS: Record<string, string> = {
	bitcoin: 'bitcoind',
	lightning: 'lnd',
	ordinals: 'ord',
	nextcloud: 'web',
	'core-lightning': 'lightningd',
	'home-assistant': 'server',
	'bitcoin-knots': 'bitcoind',
	immich: 'server',
	photoprism: 'web',
}

// PTY sizes come from the browser: bounded integers only
function isDimension(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 1000
}

// Control messages arrive as binary frames. Only the resize message exists so far.
function parseResize(message: string) {
	try {
		const {type, cols, rows} = JSON.parse(message)
		if (type === 'resize' && isDimension(cols) && isDimension(rows)) return {cols, rows}
	} catch {
		// Not JSON: ignored
	}
}

// Control messages to the client are binary frames too, so shell output can never be mistaken for one
function sendControl(ws: WebSocket, message: {type: 'ready'; resize: true} | {type: 'exit'}) {
	if (ws.readyState === WebSocket.OPEN) ws.send(Buffer.from(JSON.stringify(message)), {binary: true})
}

export default function createTerminalWebSocketHandler({
	umbreld,
	logger,
}: {
	umbreld: Umbreld
	logger: ReturnType<typeof createLogger>
}) {
	return async function (ws: WebSocket, request: http.IncomingMessage) {
		let ptyProcess: IPty | undefined
		let socketClosed = false
		// Install cleanup before any asynchronous app/container lookup. Otherwise
		// an early disconnect can be missed and leave a later-spawned PTY orphaned.
		ws.once('close', () => {
			socketClosed = true
			ptyProcess?.kill()
		})

		try {
			const {searchParams} = new URL(`https://localhost/${request.url}`)
			const appId = searchParams.get('appId')
			const cols = Number(searchParams.get('cols'))
			const rows = Number(searchParams.get('rows'))
			const size = {cols: isDimension(cols) ? cols : 80, rows: isDimension(rows) ? rows : 24}

			if (appId) {
				const app = await umbreld.apps.getApp(appId)
				const [manifest, compose] = await Promise.all([app.readManifest(), app.readCompose()])
				let container

				// If app has specified a default shell in it's manifest use that
				if (manifest.defaultShell) {
					container = compose.services![manifest.defaultShell]?.container_name
				}

				// If we don't have a default container specified, use a predefined lookup
				if (!container) {
					container = container = compose.services![DEFAULT_SHELL_CONTAINERS[app.id]]?.container_name
				}

				// If we still don't have a default container use the first container as a fallback
				if (!container) {
					container = Object.values(compose.services!).filter((service) => service.image && service.container_name)[0]
						?.container_name as string
				}
				if (socketClosed || ws.readyState !== WebSocket.OPEN) return

				// Launch terminal with interactive docker shell
				// We set a consistent '$ ' prompt across different containers regardless of the shell environment (bash or sh)
				// by overriding any existing PS1 settings.
				// We prioritize bash for better feature support but fall back to sh if bash is not available.
				// We disable bashrc with `--norc` to make sure the prompt isn't overridden.
				ptyProcess = pty.spawn(
					'docker',
					[
						'exec',
						'-it',
						container,
						'/bin/sh',
						'-c',
						`
						export PS1='$ '
						if command -v bash >/dev/null 2>&1; then
							exec bash --norc
						else
							exec sh
						fi
						`,
					],
					{name: 'xterm-color', ...size},
				)
			} else {
				// Get username of first non-root user on the system
				const {stdout: username} = await $`id -nu 1000`
				if (socketClosed || ws.readyState !== WebSocket.OPEN) return
				// launch terminal with non-root user
				ptyProcess = pty.spawn(
					'sudo',
					['--user', username, '--login', 'bash', '-c', 'if [ -f /etc/motd ]; then cat /etc/motd; fi; exec bash'],
					{name: 'xterm-color', ...size},
				)
			}
			// Stream output from the shell to the WebSocket
			ptyProcess.onData((data) => {
				if (ws.readyState === WebSocket.OPEN) ws.send(data)
			})

			// Once the shell exits there is nothing left to talk to: drop the PTY so late frames
			// are ignored, tell the client the session ended by itself, and close the socket.
			ptyProcess.onExit(() => {
				ptyProcess = undefined
				sendControl(ws, {type: 'exit'})
				if (ws.readyState === WebSocket.OPEN) ws.close()
			})

			// A hostile peer can continue delivering buffered frames after a graceful
			// close begins. Never write terminal input unless the socket is fully open.
			ws.on('message', (data, isBinary) => {
				if (ws.readyState !== WebSocket.OPEN) return
				// Text frames are raw keystrokes. Control messages travel as binary frames so
				// pasted JSON is never mistaken for a command and older clients keep working.
				if (!isBinary) return ptyProcess?.write(data.toString())
				const resize = parseResize(data.toString())
				if (!resize) return
				// A PTY closes before it reports its exit, and resizing a closed one throws. Nothing
				// catches a throw in this listener, so a late resize must never be allowed to escape.
				try {
					ptyProcess?.resize(resize.cols, resize.rows)
				} catch {
					// The shell is on its way out: there is nothing left to resize
				}
			})

			// Tells the client it may send resize messages. One that never hears this keeps
			// its terminal at the size it connected with.
			sendControl(ws, {type: 'ready', resize: true})
		} catch (error) {
			logger.error(`Terminal socket`, error)
			if (ws.readyState === WebSocket.OPEN) ws.close()
		}
	}
}
