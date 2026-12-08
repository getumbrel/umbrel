import assert from 'node:assert/strict'
import test from 'node:test'

import {controlCharacter, keySequence} from './terminal-keys.ts'

test('arrows follow the cursor key mode the running program asked for', () => {
	assert.equal(keySequence('up'), '\x1b[A')
	assert.equal(keySequence('left', {applicationCursor: true}), '\x1bOD')
})

test('ctrl with an arrow sends the word movement form in either cursor mode', () => {
	assert.equal(keySequence('right', {ctrl: true}), '\x1b[1;5C')
	assert.equal(keySequence('left', {ctrl: true, applicationCursor: true}), '\x1b[1;5D')
})

test('esc and tab ignore modifiers', () => {
	assert.equal(keySequence('esc', {ctrl: true}), '\x1b')
	assert.equal(keySequence('tab'), '\t')
})

test('ctrl turns one typed character into its control code', () => {
	assert.equal(controlCharacter('c'), '\x03')
	assert.equal(controlCharacter('C'), '\x03')
	assert.equal(controlCharacter('['), '\x1b')
	assert.equal(controlCharacter(' '), '\x00')
	assert.equal(controlCharacter('?'), '\x7f')
})

test('ctrl leaves alone what it has no meaning with', () => {
	assert.equal(controlCharacter('1'), undefined)
	assert.equal(controlCharacter('ls'), undefined)
	assert.equal(controlCharacter(''), undefined)
	assert.equal(controlCharacter('é'), undefined)
})
