import {expect, test} from 'vitest'

import {filesWarmPaths, prefetchHome, type TrpcUtils} from './data'

// A stand-in for tRPC's utils that keeps what was asked for
function utilsFor(user: {role: 'owner' | 'member'; sambaEnabled?: boolean}) {
	const asked: string[] = []
	const procedure = (path: string): unknown =>
		new Proxy(() => {}, {
			get: (_, key: string) =>
				key === 'prefetch' || key === 'fetch'
					? async () => {
							asked.push(path)
							return path === 'user.get' ? user : path === 'widget.enabled' ? [] : undefined
						}
					: procedure(path ? `${path}.${key}` : key),
		})
	return {utils: procedure('') as TrpcUtils, asked}
}

test('Home asks for shortcuts only for the owner', async () => {
	const owner = utilsFor({role: 'owner'})
	await prefetchHome(owner.utils)
	expect(owner.asked).toContain('shortcuts.list')

	const member = utilsFor({role: 'member'})
	await prefetchHome(member.utils)
	expect(member.asked).not.toContain('shortcuts.list')
	// Everything else is asked for either way
	expect(member.asked).toEqual(expect.arrayContaining(['user.get', 'apps.list', 'notifications.get', 'widget.enabled']))
})

test("Files warms what is the owner's only for the owner", () => {
	const ownersAlone = ['files.listNetworkShares', 'files.externalDevices', 'files.memberShares']
	expect(filesWarmPaths({role: 'owner', sambaEnabled: true})).toEqual(
		expect.arrayContaining(['files.shares', ...ownersAlone]),
	)
	// A member allowed shares over the network has shares of their own
	const sharing = filesWarmPaths({role: 'member', sambaEnabled: true})
	expect(sharing).toContain('files.shares')
	for (const path of ownersAlone) expect(sharing).not.toContain(path)
	const member = filesWarmPaths({role: 'member', sambaEnabled: false})
	for (const path of ['files.shares', ...ownersAlone]) expect(member).not.toContain(path)
	expect(member).toEqual(expect.arrayContaining(['user.get', 'files.favorites', 'files.cloud.syncs']))
	// A member's "Shared with you" is part of their first screen; the owner has none
	expect(member).toContain('files.sharedWithMe')
	expect(filesWarmPaths({role: 'owner'})).not.toContain('files.sharedWithMe')
})
