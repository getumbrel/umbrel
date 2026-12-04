// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {FolderTrail, folderTrailSegments} from './folder-trail'

;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const owner = {homePath: '/Home', homeName: 'Ada’s Umbrel', appsName: 'Apps'}

describe('folderTrailSegments', () => {
	test('starts below the account’s home', () => {
		expect(folderTrailSegments('/Home/Documents/Taxes/2025', owner)).toEqual(['Documents', 'Taxes', '2025'])
		expect(folderTrailSegments('/Home/Photos', owner)).toEqual(['Photos'])
	})

	test('names home itself', () => {
		expect(folderTrailSegments('/Home', owner)).toEqual(['Ada’s Umbrel'])
	})

	test('starts below a member’s own home', () => {
		const member = {...owner, homePath: '/Users/luna', homeName: 'Luna’s Umbrel'}
		expect(folderTrailSegments('/Users/luna/Music/Live', member)).toEqual(['Music', 'Live'])
	})

	test('starts a drive, a network share and an app’s folder at what Files calls them', () => {
		expect(folderTrailSegments('/External/Backup SSD/Films/2024', owner)).toEqual(['Backup SSD', 'Films', '2024'])
		expect(folderTrailSegments('/Network/nas.local/media/Shows', owner)).toEqual(['media', 'Shows'])
		expect(folderTrailSegments('/Apps/jellyfin/config', owner)).toEqual(['Apps', 'jellyfin', 'config'])
	})

	test('keeps a folder whose name only starts like home', () => {
		expect(folderTrailSegments('/Homework/Maths', owner)).toEqual(['Homework', 'Maths'])
	})
})

describe('FolderTrail', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>
	beforeEach(() => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})

	test('writes the folders above, then the folder, and the whole way as its title', async () => {
		await act(async () => root.render(<FolderTrail segments={['Documents', 'Taxes', '2025']} />))
		const trail = container.firstElementChild!
		expect([...trail.querySelectorAll('span')].map((span) => span.textContent)).toEqual(['Documents', 'Taxes', '2025'])
		expect(trail.getAttribute('title')).toBe('Documents / Taxes / 2025')
		// Paths read left to right in every language
		expect(trail.getAttribute('dir')).toBe('ltr')
	})

	test('writes a folder at the top of home alone', async () => {
		await act(async () => root.render(<FolderTrail segments={['Photos']} />))
		expect(container.textContent).toBe('Photos')
		expect(container.querySelector('svg')).toBeNull()
	})
})
