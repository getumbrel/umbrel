// What the keys a phone's keyboard lacks send to the shell

export type TerminalKey = 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right'

const ARROW_FINAL = {up: 'A', down: 'B', right: 'C', left: 'D'} as const

export function keySequence(
	key: TerminalKey,
	{applicationCursor = false, ctrl = false}: {applicationCursor?: boolean; ctrl?: boolean} = {},
) {
	if (key === 'esc') return '\x1b'
	if (key === 'tab') return '\t'
	const final = ARROW_FINAL[key]
	// Ctrl with an arrow moves by a word in most shells and editors
	if (ctrl) return `\x1b[1;5${final}`
	// Full-screen programs switch the cursor keys to application mode and expect the ESC O form
	return `\x1b${applicationCursor ? 'O' : '['}${final}`
}

/**
 * The control character Ctrl makes of one typed character, as a hardware
 * keyboard would: Ctrl+C is 0x03, Ctrl+[ is Esc. Undefined for anything Ctrl
 * has no meaning with, such as a digit or a pasted word.
 */
export function controlCharacter(data: string) {
	if (data.length !== 1) return undefined
	if (data === ' ') return '\x00'
	if (data === '?') return '\x7f'
	const code = data.toUpperCase().charCodeAt(0)
	if (code < 64 || code > 95) return undefined
	return String.fromCharCode(code & 31)
}
