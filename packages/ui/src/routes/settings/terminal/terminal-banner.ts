// umbrelOS greets a terminal with /etc/motd: an umbrella drawn 44 columns wide
// and a warning in a box 79 columns wide. A phone's terminal is narrower than
// both, and a box that wraps is unreadable, so on a narrow terminal the box's
// words are set as prose that fits, and the umbrella is dropped if it cannot fit.

const BOX_WIDTH = 79
const ART_WIDTH = 44
// The box: its title rule, rows between bars, and its closing rule
const BOX = /- Warning -+\r?\n((?:\|[^\r\n]*\|\r?\n)+)-{20,}\r?\n/
// Long enough for the whole banner; anything past this is not one
const MAX_BANNER_LENGTH = 4096
// A shell prompt, with any color codes after it: the banner, if there was one, is over
const ESCAPE = String.fromCharCode(27)
const PROMPT = new RegExp(`[$#] (?:${ESCAPE}\\[[0-9;?]*[A-Za-z])*$`)

function wrapWords(text: string, width: number) {
	const lines: string[] = []
	let line = ''
	for (const word of text.split(/\s+/).filter(Boolean)) {
		if (line && line.length + 1 + word.length > width) {
			lines.push(line)
			line = word
		} else {
			line = line ? `${line} ${word}` : word
		}
	}
	if (line) lines.push(line)
	return lines
}

/** The banner refitted to `cols`, or undefined if `output` holds no whole banner yet */
export function fitBanner(output: string, cols: number) {
	const box = BOX.exec(output)
	if (!box) return undefined
	const before = output.slice(0, box.index)
	const after = output.slice(box.index + box[0].length)
	const words = box[1]
		.split(/\r?\n/)
		.map((row) => row.replace(/^\|\s?/, '').replace(/\s*\|$/, ''))
		.join(' ')
	const prose = wrapWords(words, cols).join('\r\n')
	// The umbrella is everything the banner prints before the box
	const art = cols >= ART_WIDTH ? before : ''
	return `${art}${prose}\r\n${after}`
}

/**
 * Passes a session's first output through `fitBanner`. It holds output back
 * only until the banner is whole or a prompt shows there is none; `flush`
 * releases whatever is held if neither comes.
 */
export function createBannerFilter(cols: number) {
	let held: string | undefined = cols < BOX_WIDTH ? '' : undefined
	return {
		push(chunk: string) {
			if (held === undefined) return chunk
			held += chunk
			const fitted = fitBanner(held, cols)
			if (fitted === undefined && held.length < MAX_BANNER_LENGTH && !PROMPT.test(held)) return ''
			const output = fitted ?? held
			held = undefined
			return output
		},
		isHolding() {
			return held !== undefined
		},
		flush() {
			const output = held ?? ''
			held = undefined
			return output
		},
	}
}
