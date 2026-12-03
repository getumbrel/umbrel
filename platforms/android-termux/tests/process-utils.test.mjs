import test from 'node:test'
import assert from 'node:assert/strict'
import {isPidEntry, formatPidFile} from '../runtime/process-utils.mjs'

test('accepts only numeric /proc entries', () => {
  assert.equal(isPidEntry('1'), true)
  assert.equal(isPidEntry('24873'), true)
  for (const value of ['', '.', '..', 'self', 'thread-self', '12x', '-2', ' 12']) {
    assert.equal(isPidEntry(value), false, String(value))
  }
})

test('writes a PID file with a real trailing newline', () => {
  assert.equal(formatPidFile(123), '123\n')
  assert.throws(() => formatPidFile(0), /positive safe integer/)
  assert.throws(() => formatPidFile(Number.MAX_SAFE_INTEGER + 1), /positive safe integer/)
})
