export type TerminalSocket = {
	addEventListener(type: 'open' | 'error' | 'close', listener: () => void): void
}

export async function createAuthenticatedTerminalSocket<T extends TerminalSocket>({
	getTicket,
	createSocket,
	isCancelled,
	onConnected,
	onDisconnected,
}: {
	getTicket: () => Promise<string>
	createSocket: (ticket: string) => T
	isCancelled: () => boolean
	onConnected: () => void
	onDisconnected: () => void
}): Promise<T | undefined> {
	try {
		const ticket = await getTicket()
		if (isCancelled()) return

		const socket = createSocket(ticket)
		socket.addEventListener('open', () => {
			if (!isCancelled()) onConnected()
		})
		const handleDisconnect = () => {
			if (!isCancelled()) onDisconnected()
		}
		socket.addEventListener('error', handleDisconnect)
		socket.addEventListener('close', handleDisconnect)
		return socket
	} catch {
		if (!isCancelled()) onDisconnected()
	}
}

// Keystrokes and output travel as text frames. Anything else the two ends say
// to each other travels as JSON in a binary frame, so that text a user pastes
// can never be taken for a message.

/** What the server may tell the terminal */
export type TerminalServerMessage =
	// Sent once, first: what this server can do. A server that never sends it can do none of it.
	| {type: 'ready'; resize: boolean}
	// The shell has exited
	| {type: 'exit'}

export function parseServerMessage(data: ArrayBuffer): TerminalServerMessage | undefined {
	try {
		const message = JSON.parse(new TextDecoder().decode(data))
		if (message?.type === 'ready') return {type: 'ready', resize: message.resize === true}
		if (message?.type === 'exit') return {type: 'exit'}
	} catch {
		// Not a message
	}
}

/** Tells the server the terminal's new size, for it to pass to the shell */
export function encodeResize(cols: number, rows: number) {
	return new TextEncoder().encode(JSON.stringify({type: 'resize', cols, rows}))
}
