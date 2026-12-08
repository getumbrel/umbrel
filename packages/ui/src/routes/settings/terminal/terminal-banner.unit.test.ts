import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

import {createBannerFilter, fitBanner} from './terminal-banner.ts'

// The banner umbrelOS really ships, as a terminal receives it: with CRLF line endings.
// If this file's layout changes, the filter must change with it.
const motd = readFileSync(new URL('../../../../../os/overlay/etc/motd', import.meta.url), 'utf8')
const banner = motd.replaceAll('\n', '\r\n')
const prompt = 'umbrel@umbrel:~$ '

test('sets the warning as prose that fits a phone and keeps the umbrella when it fits', () => {
	const fitted = fitBanner(banner + prompt, 48)
	assert.ok(fitted)
	const lines = fitted.split('\r\n')
	assert.ok(lines.every((line) => line.length <= 48))
	assert.ok(fitted.includes('GGGGGGGGGGl#Sp'))
	assert.ok(!fitted.includes('|'))
	assert.ok(!fitted.includes('- Warning'))
	assert.match(
		fitted.replaceAll('\r\n', ' '),
		/Terminal access is only enabled for debugging purposes\. Any modifications/,
	)
	assert.match(fitted.replaceAll('\r\n', ' '), /or use an app like Portainer\./)
	assert.ok(fitted.endsWith(`\r\n\r\n${prompt}`))
})

test('drops the umbrella when the terminal is narrower than it', () => {
	const fitted = fitBanner(banner, 36)
	assert.ok(fitted)
	assert.ok(!fitted.includes('GGG'))
	assert.ok(fitted.startsWith('Terminal access is only enabled'))
	assert.ok(fitted.split('\r\n').every((line) => line.length <= 36))
})

test('leaves output with no banner alone', () => {
	assert.equal(fitBanner(prompt, 40), undefined)
})

test('a wide terminal gets everything untouched and unheld', () => {
	const filter = createBannerFilter(80)
	assert.equal(filter.push(banner.slice(0, 100)), banner.slice(0, 100))
	assert.equal(filter.flush(), '')
})

test('a terminal exactly as wide as the box shows it as it is', () => {
	const filter = createBannerFilter(79)
	assert.equal(filter.isHolding(), false)
	assert.equal(filter.push(banner), banner)
	assert.equal(createBannerFilter(78).isHolding(), true)
})

test('holds a banner that arrives in pieces until it is whole', () => {
	const filter = createBannerFilter(48)
	assert.equal(filter.push(banner.slice(0, 300)), '')
	const output = filter.push(banner.slice(300) + prompt)
	assert.equal(output, fitBanner(banner + prompt, 48))
	// Everything after the banner passes straight through
	assert.equal(filter.push('ls\r\n'), 'ls\r\n')
})

test('a prompt with no banner before it is shown at once', () => {
	const filter = createBannerFilter(48)
	assert.equal(filter.push('\x1b[32mumbrel@umbrel\x1b[0m:~$ \x1b[0m'), '\x1b[32mumbrel@umbrel\x1b[0m:~$ \x1b[0m')
	assert.equal(filter.isHolding(), false)
})

test('releases held output when neither a banner nor a prompt comes', () => {
	const filter = createBannerFilter(48)
	assert.equal(filter.push('Last login'), '')
	assert.equal(filter.isHolding(), true)
	assert.equal(filter.flush(), 'Last login')
	assert.equal(filter.push('ls'), 'ls')
})

test('stops holding once the output is longer than any banner', () => {
	const filter = createBannerFilter(48)
	const noise = 'x'.repeat(5000)
	assert.equal(filter.push(noise), noise)
})
