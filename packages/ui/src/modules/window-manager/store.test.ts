import {describe, expect, test} from 'vitest'

import {sectionForPath} from './sections'
import {nextWindowState, settleLeaving} from './store'

const home = {target: null, contentKey: null, leavingKey: null}

describe('sectionForPath', () => {
	test('every path under a window is that window', () => {
		expect(sectionForPath('/files')).toBe('files')
		expect(sectionForPath('/files/Home/Documents')).toBe('files')
		expect(sectionForPath('/photos/albums/1')).toBe('photos')
		expect(sectionForPath('/app-store/bitcoin')).toBe('app-store')
		expect(sectionForPath('/community-app-store/abc/app')).toBe('community-app-store')
		expect(sectionForPath('/settings/2fa')).toBe('settings')
		expect(sectionForPath('/edit-widgets')).toBe('edit-widgets')
	})

	test('Home, Machines and look-alike paths are no window', () => {
		expect(sectionForPath('/')).toBeNull()
		expect(sectionForPath('/machines/1')).toBeNull()
		expect(sectionForPath('/filesystem')).toBeNull()
		expect(sectionForPath('/settingsx')).toBeNull()
	})
})

describe('nextWindowState', () => {
	test('opening from Home puts the window in front', () => {
		expect(nextWindowState(home, '/files/Home')).toEqual({
			target: 'files',
			contentKey: 'files',
			leavingKey: null,
		})
	})

	test('a move inside a window, or a dialog, changes nothing', () => {
		const files = nextWindowState(home, '/files/Home')
		expect(nextWindowState(files, '/files/Home/Documents')).toBe(files)
	})

	test('closing keeps the content in front while it leaves, then lets it go', () => {
		const closing = nextWindowState(nextWindowState(home, '/settings'), '/')
		expect(closing).toMatchObject({target: null, contentKey: 'settings', leavingKey: 'settings'})
		expect(settleLeaving(closing)).toEqual({leavingKey: null, contentKey: null})
	})

	test('reopening while it leaves takes the same content back', () => {
		const closing = nextWindowState(nextWindowState(home, '/settings'), '/')
		expect(nextWindowState(closing, '/settings')).toMatchObject({
			target: 'settings',
			contentKey: 'settings',
			leavingKey: null,
		})
	})

	test('another window while one leaves fades the leaving one out under it', () => {
		const closing = nextWindowState(nextWindowState(home, '/settings'), '/')
		expect(nextWindowState(closing, '/photos')).toMatchObject({
			target: 'photos',
			contentKey: 'photos',
			leavingKey: 'settings',
		})
	})

	test('switching fades the window in front out under the next', () => {
		let state = nextWindowState(home, '/files')
		state = nextWindowState(state, '/photos')
		expect(state).toMatchObject({contentKey: 'photos', leavingKey: 'files'})
		state = {...state, ...settleLeaving(state)}
		expect(nextWindowState(state, '/settings')).toMatchObject({contentKey: 'settings', leavingKey: 'photos'})
	})

	test('the widget editor closes the sheet like Home does', () => {
		const state = nextWindowState(nextWindowState(home, '/files'), '/edit-widgets')
		expect(state).toMatchObject({target: 'edit-widgets', contentKey: 'files', leavingKey: 'files'})
		expect(settleLeaving(state)).toEqual({leavingKey: null, contentKey: null})
	})
})
