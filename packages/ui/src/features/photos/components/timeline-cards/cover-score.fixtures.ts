// Real candidates: every item the dev library holds for July 2026, as
// photos.items.list returned them (ids cut to eight characters). One is a
// photograph a phone took (it carries a time zone and a place); the other
// forty-seven are generated test graphics, a screenshot and a panorama among
// them, saved in batches. Cut by ym/build/engine/fixtures.mjs.

import type {Item} from '@/features/photos/hooks/use-items'

type Row = [
	id: string,
	takenAt: number,
	width: number,
	height: number,
	tint: number,
	takenAtOffsetMinutes: number | undefined,
	subKind: Item['subKind'],
	located: boolean,
]

// prettier-ignore
const rows: Row[] = [
	['0269f32e', 1784954717000, 1600, 1200, 0x55708d, undefined, undefined, false],
	['1808989c', 1784868317000, 1600, 1200, 0x6a548c, undefined, undefined, false],
	['e736da78', 1784868223000, 1200, 1600, 0x6d5594, undefined, undefined, false],
	['305b5321', 1784868173000, 1600, 1200, 0x7f9156, undefined, undefined, false],
	['a1d8eb54', 1784868085000, 1179, 2556, 0x925e57, undefined, undefined, false],
	['aa22d871', 1784868051000, 1600, 1200, 0x559e68, undefined, undefined, false],
	['c0b267c8', 1784867992000, 1200, 1600, 0x578d83, undefined, undefined, false],
	['a819bcb1', 1784867942000, 1200, 1600, 0x56818e, undefined, undefined, false],
	['bee33871', 1784608742000, 1600, 1200, 0x5b9162, undefined, undefined, false],
	['e7b27019', 1784608636000, 1600, 900, 0x566c90, undefined, undefined, false],
	['936c12eb', 1784608540000, 900, 1600, 0x937956, undefined, undefined, false],
	['c1852c3c', 1784608240000, 1600, 900, 0x87546f, undefined, undefined, false],
	['7ab0e209', 1784590240000, 1600, 1200, 0x5c8c7f, undefined, undefined, false],
	['0d30912c', 1784590158000, 1600, 900, 0x76539c, undefined, undefined, false],
	['0b1207eb', 1784590099000, 1600, 1200, 0x5a8996, undefined, undefined, false],
	['30fbb7ce', 1784431306000, 1536, 1024, 0x4e3f3c, -420, undefined, true],
	['fed7394c', 1784330899000, 1200, 1600, 0x987e57, undefined, undefined, false],
	['13108a40', 1784330809000, 1600, 900, 0x918553, undefined, undefined, false],
	['eb590f60', 1784330706000, 1600, 1200, 0x718b57, undefined, undefined, false],
	['d286d2e8', 1784330661000, 1600, 1200, 0x915c69, undefined, undefined, false],
	['3dcc22a6', 1784330621000, 900, 1600, 0x597596, undefined, undefined, false],
	['17c16890', 1784330321000, 1600, 1200, 0x9e8258, undefined, undefined, false],
	['065e3cc2', 1784330295000, 1179, 2556, 0x537e83, undefined, undefined, false],
	['9900e363', 1784330230000, 1179, 2556, 0x948e50, undefined, undefined, false],
	['7208944b', 1784330117000, 1200, 1600, 0x88558e, undefined, undefined, false],
	['81bb9968', 1784070917000, 1600, 900, 0x5b9a69, undefined, undefined, false],
	['9aa636e6', 1784070877000, 1600, 1200, 0x589b79, undefined, undefined, false],
	['54b21110', 1784070577000, 1200, 1600, 0x6a955d, undefined, undefined, false],
	['01a91677', 1784070470000, 1179, 2556, 0x9f5274, undefined, undefined, false],
	['c05547e5', 1784070433000, 1200, 1600, 0x568865, undefined, undefined, false],
	['569c2d6a', 1784070324000, 1200, 1600, 0x5d6699, undefined, undefined, false],
	['ad3e7488', 1784070283000, 1200, 1600, 0x598381, undefined, undefined, false],
	['4e4a7cd4', 1784052283000, 1179, 2556, 0x537d91, undefined, undefined, false],
	['10b57ae2', 1784052212000, 1200, 1600, 0x5c6d91, undefined, undefined, false],
	['9c070fa5', 1784034212000, 1200, 1600, 0x915678, undefined, undefined, false],
	['1957cead', 1784034177000, 1200, 1600, 0x596288, undefined, undefined, false],
	['cf5241a9', 1784034153000, 1200, 1600, 0x8e5866, undefined, undefined, false],
	['1e0bac9e', 1783947753000, 1200, 1600, 0x915b7f, undefined, undefined, false],
	['a8f8b9a8', 1783947730000, 1400, 1400, 0x5d9a99, undefined, undefined, false],
	['9c22340e', 1783947672000, 1400, 1400, 0x926163, undefined, undefined, false],
	['fe5deaff', 1783929672000, 1600, 1200, 0x598681, undefined, undefined, false],
	['787d8059', 1783929570000, 1200, 1600, 0x937653, undefined, undefined, false],
	['55593a74', 1783911570000, 900, 1600, 0x7f538d, undefined, undefined, false],
	['31690f73', 1783538552000, 256, 256, 0x6c69fa, undefined, 'screenshot', false],
	['bdd632ad', 1783133970000, 1600, 900, 0x596a9a, undefined, undefined, false],
	['0f3b6027', 1783133938000, 1200, 1600, 0x7f8c54, undefined, undefined, false],
	['1bc2b2db', 1783133913000, 1179, 2556, 0x9e7251, undefined, undefined, false],
	['ce2601aa', 1783133862000, 2400, 800, 0x56857e, undefined, 'panorama', false],
]

export const JULY_2026: Item[] = rows.map(([id, takenAt, width, height, tint, takenAtOffsetMinutes, subKind]) => ({
	id,
	kind: 'photo',
	takenAt,
	width,
	height,
	tint,
	isFavorite: false,
	...(takenAtOffsetMinutes !== undefined ? {takenAtOffsetMinutes} : {}),
	...(subKind ? {subKind} : {}),
}))
// The ones the map has a place for
export const JULY_2026_LOCATED = new Set(rows.filter((row) => row[7]).map(([id]) => id))
// The photograph
export const JULY_2026_PHOTOGRAPH = '30fbb7ce'
