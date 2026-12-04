import {AnimatePresence, motion, useReducedMotion} from 'motion/react'

import {useAccounts} from '@/features/photos/hooks/use-sharing'
import {cn} from '@/lib/utils'
import {AccountAvatar} from '@/modules/auth/account-avatar'
import {tw} from '@/utils/tw'

// A few accounts as overlapping avatars: who something is shared with, or by.
// Each stands a little over the one before it, and past `max` the rest are a
// count, over the last face, so its + is never under one. Each has a thin
// light ring, which is what parts it from the one it stands over.
//
// Whoever joins or leaves while it is on screen does so in place: a face
// grows into the row as the others make room, and closes up behind one that
// goes. A stack that is there from the start is simply there.
export function AvatarStack({
	userIds,
	size = 20,
	max = 3,
	className,
}: {
	userIds: readonly string[]
	size?: number
	max?: number
	className?: string
}) {
	const {account} = useAccounts()
	const reduceMotion = useReducedMotion() ?? false
	const shown = userIds.slice(0, userIds.length > max ? max - 1 : max)
	const more = userIds.length - shown.length
	const overlap = size * 0.3
	const gone = {width: 0, marginLeft: 0, opacity: 0, scale: 0.5}
	// The place each has in the row: its own width, drawn in under the one before it
	const placed = (index: number) => ({width: size, marginLeft: index === 0 ? 0 : -overlap, opacity: 1, scale: 1})
	const transition = reduceMotion ? {duration: 0} : ({type: 'spring', duration: 0.4, bounce: 0.15} as const)
	const slots = [
		...shown.map((userId) => ({key: userId, userId})),
		...(more > 0 ? [{key: 'more', userId: undefined}] : []),
	]
	return (
		<span aria-hidden className={cn('flex shrink-0 items-center', userIds.length === 0 && 'hidden', className)}>
			<AnimatePresence initial={false}>
				{slots.map(({key, userId}, index) => (
					// The slot gives the room; what stands in it keeps its size, so
					// a face is never squeezed on its way in or out
					<motion.span
						key={key}
						className='flex shrink-0 justify-center'
						style={{zIndex: index + 1, height: size}}
						initial={gone}
						animate={placed(index)}
						exit={gone}
						transition={transition}
					>
						{userId === undefined ? (
							<span
								className={cn(
									'flex shrink-0 items-center justify-center rounded-full bg-neutral-700 font-semibold -tracking-3 text-white/90',
									ringClass,
								)}
								style={{width: size, height: size, fontSize: Math.max(9, size * 0.5)}}
							>
								+{more}
							</span>
						) : (
							<span className={cn('shrink-0 rounded-full', ringClass)}>
								{/* (The avatar's own drop shadow is for a page, not a row of them) */}
								<AccountAvatar
									name={account(userId).name}
									userId={userId}
									avatarUrl={account(userId).avatarUrl}
									size={size}
									className='!shadow-none'
								/>
							</span>
						)}
					</motion.span>
				))}
			</AnimatePresence>
		</span>
	)
}

const ringClass = tw`ring-1 ring-slate-200/25`

// The names behind a stack, for whoever cannot see it: "Sarah and Tom".
// `you` puts the account looking first, in its own word: "You, Sarah and Tom".
export function useAccountNames() {
	const {account} = useAccounts()
	return (userIds: readonly string[], locale: string, you?: string) => {
		const names = [...(you ? [you] : []), ...userIds.map((userId) => account(userId).name)]
		try {
			return new Intl.ListFormat(locale, {style: 'long', type: 'conjunction'}).format(names)
		} catch {
			return names.join(', ')
		}
	}
}
