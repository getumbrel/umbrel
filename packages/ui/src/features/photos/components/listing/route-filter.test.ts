import {describe, expect, test} from 'vitest'

import type {SearchFilter} from '@/features/photos/components/view-context'
import type {ItemFilter} from '@/features/photos/hooks/use-items'

import {composeRouteFilter, isWholeLibrary, type RouteParameters} from './route-filter'

describe('Photos route filters', () => {
	test.each<[RouteParameters, ItemFilter]>([
		[{}, {}],
		[{section: 'photos'}, {kind: 'photo'}],
		[{section: 'videos'}, {kind: 'video'}],
		[{section: 'live-photos'}, {subKind: 'live'}],
		[{section: 'panoramas'}, {subKind: 'panorama'}],
		[{section: 'screenshots'}, {subKind: 'screenshot'}],
		[{section: '360'}, {subKind: 'spherical'}],
		[{section: 'favorites'}, {favorite: true}],
		[{section: 'deleted'}, {deleted: true}],
		[{section: 'hidden'}, {hidden: true}],
		[{sourceId: 'source-a'}, {sourceIds: ['source-a']}],
		[{albumId: 'album-a'}, {albumIds: ['album-a']}],
		[{personId: 'person-a'}, {personIds: ['person-a']}],
	])('the fixed filter for %j', (route, filter) => {
		expect(composeRouteFilter(route, {})).toStrictEqual(filter)
	})

	test.each<[RouteParameters, SearchFilter, ItemFilter]>([
		[{section: 'videos'}, {kind: undefined}, {kind: 'video'}],
		[
			{section: 'live-photos'},
			{subKind: undefined, dates: [{from: 10, to: 20}]},
			{subKind: 'live', dates: [{from: 10, to: 20}]},
		],
		[{sourceId: 'source-a'}, {sourceIds: undefined, kind: 'photo'}, {sourceIds: ['source-a'], kind: 'photo'}],
		[
			{albumId: 'album-a'},
			{albumIds: undefined, personIds: ['person-a']},
			{albumIds: ['album-a'], personIds: ['person-a']},
		],
		[
			{personId: 'person-a'},
			{personIds: undefined, albumIds: ['album-a']},
			{personIds: ['person-a'], albumIds: ['album-a']},
		],
		[{section: 'favorites'}, {kind: 'video'}, {kind: 'video', favorite: true}],
		[{section: 'deleted'}, {dates: [{from: 10, to: 20}]}, {dates: [{from: 10, to: 20}], deleted: true}],
	])('search narrows rather than clears %j', (route, searchFilter, filter) => {
		expect(composeRouteFilter(route, searchFilter)).toStrictEqual(filter)
	})

	test.each<[RouteParameters, SearchFilter, ItemFilter]>([
		[{section: 'videos'}, {kind: 'photo'}, {kind: 'video'}],
		[{section: 'panoramas'}, {subKind: 'screenshot'}, {subKind: 'panorama'}],
		[{sourceId: 'source-a'}, {sourceIds: ['source-b']}, {sourceIds: ['source-a']}],
		[{albumId: 'album-a'}, {albumIds: ['album-b']}, {albumIds: ['album-a']}],
		[{personId: 'person-a'}, {personIds: ['person-b']}, {personIds: ['person-a']}],
	])('a conflicting search token cannot broaden %j', (route, searchFilter, filter) => {
		expect(composeRouteFilter(route, searchFilter)).toStrictEqual(filter)
	})

	// Only mine: the library without what others share with it. An album is
	// what was put in it whoever by, a source is one account's photos already
	// and a person is everyone's photos of them, so none of those is narrowed.
	// Nor is Hidden, which is whatever the account itself put away.
	test.each<[RouteParameters, ItemFilter]>([
		[{}, {mine: true}],
		[{section: 'videos'}, {mine: true, kind: 'video'}],
		[{section: 'favorites'}, {mine: true, favorite: true}],
		[{personId: 'person-a'}, {personIds: ['person-a']}],
		[{albumId: 'album-a'}, {albumIds: ['album-a']}],
		[{sourceId: 'account:sarah'}, {sourceIds: ['account:sarah']}],
		[{section: 'hidden'}, {hidden: true}],
	])('only mine narrows the library as a whole, not an album, a source or a person: %j', (route, filter) => {
		expect(composeRouteFilter(route, {}, undefined, true)).toStrictEqual(filter)
	})

	// A search of the library that names an album or a source is of that
	// album or source: someone's source would otherwise never find anything
	test.each<[SearchFilter, ItemFilter]>([
		[{sourceIds: ['account:sarah']}, {sourceIds: ['account:sarah']}],
		[{albumIds: ['album-a']}, {albumIds: ['album-a']}],
		[
			{sourceIds: [], albumIds: []},
			{mine: true, sourceIds: [], albumIds: []},
		],
		[{kind: 'video'}, {mine: true, kind: 'video'}],
		[{personIds: ['person-a']}, {mine: true, personIds: ['person-a']}],
	])('only mine leaves a search that names an album or a source alone: %j', (searchFilter, filter) => {
		expect(composeRouteFilter({}, searchFilter, undefined, true)).toStrictEqual(filter)
	})

	test('a library nobody has narrowed asks exactly what it always asked', () => {
		expect(composeRouteFilter({}, {}, undefined, false)).toStrictEqual({})
		// … and narrowed to one's own it is still the whole library: its
		// calendar comes from the summary, which is asked for the same way
		expect(isWholeLibrary(composeRouteFilter({}, {}, undefined, true))).toBe(true)
		expect(isWholeLibrary(composeRouteFilter({section: 'videos'}, {}, undefined, true))).toBe(false)
	})
})
