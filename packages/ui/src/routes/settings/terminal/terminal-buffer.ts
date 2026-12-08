// The terminal's retained text, laid out one line per buffer row so a text
// layer over the terminal lines up with it row for row

type BufferLine = {isWrapped: boolean; translateToString(trimRight?: boolean): string}
export type TerminalBuffer = {length: number; getLine(row: number): BufferLine | undefined}

export type BufferSnapshot = {
	/** Every buffer row, top of the scrollback first, joined by newlines */
	text: string
	/** Where each row starts in `text` */
	rowStarts: number[]
	/** Whether each row continues the row above, which was too long for the width */
	wrapped: boolean[]
}

export function snapshotBuffer(buffer: TerminalBuffer): BufferSnapshot {
	const rows: string[] = []
	const rowStarts: number[] = []
	const wrapped: boolean[] = []
	let offset = 0
	for (let row = 0; row < buffer.length; row++) {
		const line = buffer.getLine(row)
		// Trailing spaces on a row that continues onto the next one are real text, not padding
		const continues = buffer.getLine(row + 1)?.isWrapped ?? false
		const text = line?.translateToString(!continues) ?? ''
		rows.push(text)
		rowStarts.push(offset)
		wrapped.push(line?.isWrapped ?? false)
		offset += text.length + 1
	}
	return {text: rows.join('\n'), rowStarts, wrapped}
}

/**
 * The text between two offsets of a snapshot as the shell printed it: a line
 * the terminal wrapped to fit its width comes back in one piece.
 */
export function snapshotSlice({text, rowStarts, wrapped}: BufferSnapshot, start: number, end: number) {
	let result = ''
	let from = start
	// A wrapped row's start is preceded by the newline that the layout added
	for (let row = 1; row < rowStarts.length; row++) {
		if (!wrapped[row]) continue
		const newline = rowStarts[row] - 1
		if (newline < start) continue
		if (newline >= end) break
		result += text.slice(from, newline)
		from = newline + 1
	}
	return result + text.slice(from, end)
}
