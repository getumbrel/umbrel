import assert from 'node:assert/strict'
import test from 'node:test'

import {snapshotBuffer, snapshotSlice, type TerminalBuffer} from './terminal-buffer.ts'

// Rows as xterm holds them: fixed width, padded with spaces
function fakeBuffer(rows: Array<{text: string; isWrapped?: boolean}>, cols = 10): TerminalBuffer {
	return {
		length: rows.length,
		getLine: (row) => {
			const entry = rows[row]
			if (!entry) return undefined
			const padded = entry.text.padEnd(cols)
			return {
				isWrapped: entry.isWrapped ?? false,
				translateToString: (trimRight) => (trimRight ? padded.trimEnd() : padded),
			}
		},
	}
}

test('lays out one line per row and trims the padding', () => {
	const snapshot = snapshotBuffer(fakeBuffer([{text: '$ ls'}, {text: 'a  b'}, {text: ''}]))
	assert.equal(snapshot.text, '$ ls\na  b\n')
	assert.deepEqual(snapshot.rowStarts, [0, 5, 10])
	assert.deepEqual(snapshot.wrapped, [false, false, false])
})

test('keeps the trailing spaces of a row that continues on the next', () => {
	const snapshot = snapshotBuffer(fakeBuffer([{text: 'echo one  '}, {text: 'two', isWrapped: true}]))
	assert.equal(snapshot.text, 'echo one  \ntwo')
})

test('a slice across a wrapped row reads as the single line it was', () => {
	const snapshot = snapshotBuffer(
		fakeBuffer([{text: '$ cat x'}, {text: 'abcdefghij'}, {text: 'klm', isWrapped: true}, {text: '$'}]),
	)
	assert.equal(snapshotSlice(snapshot, 0, snapshot.text.length), '$ cat x\nabcdefghijklm\n$')
	// From the middle of the first half to the middle of the second
	const start = snapshot.rowStarts[1] + 8
	const end = snapshot.rowStarts[2] + 2
	assert.equal(snapshotSlice(snapshot, start, end), 'ijkl')
})

test('a slice that ends before the wrap keeps its own text only', () => {
	const snapshot = snapshotBuffer(fakeBuffer([{text: 'abcdefghij'}, {text: 'klm', isWrapped: true}]))
	assert.equal(snapshotSlice(snapshot, 2, 5), 'cde')
	assert.equal(snapshotSlice(snapshot, 11, 13), 'kl')
})
