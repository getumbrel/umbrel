import {useEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {Popover, PopoverAnchor, PopoverContent} from '@/components/ui/popover'
import {toast} from '@/components/ui/toast'
import {confirmMerge} from '@/features/photos/components/people/merge-confirm'
import {failMergeFlight, startMergeFlight} from '@/features/photos/components/people/merge-flight'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {usePrefetchPersonFaces} from '@/features/photos/components/people/person-faces'
import {findNamesake, usePeople, usePeopleActions, type Person} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {trpcReact} from '@/trpc/trpc'

// A person's name, edited where it stands: click it, type, Enter. The name
// shows at once (the rename is optimistic); an empty one makes the person
// unnamed again.
//
// Typing the name of someone who already exists is almost always the same
// person recognised twice, so that is what Enter takes it for: it asks
// whether to merge the two, as every merge is asked (see MergeDialog), with
// both of them in the question. However fast the name was typed, and whether
// or not the offer under the field had come up yet, the question is put: a
// second person is never quietly given a name someone already has. Two
// people who do share a name are kept apart by saying so, with the offer's
// "Keep separate". The offer itself waits for the typing to rest: "Sam" is
// not offered on the way to "Samantha".
//
// The field and the label share one box (same height, same type), so
// starting and ending an edit moves nothing around it. `editing` may be
// driven from outside (a menu's Rename); left alone the name runs itself.
export function PersonName({
	person,
	editing: editingProp,
	onEditingChange,
	onMerged,
	align = 'center',
	className,
}: {
	person: Pick<Person, 'id' | 'name'>
	editing?: boolean
	onEditingChange?: (editing: boolean) => void
	// The person was folded into another: who survives
	onMerged?: (intoId: string) => void
	align?: 'center' | 'left'
	// Type and colour of the name (the field inherits them)
	className?: string
}) {
	const {t} = useTranslation()
	const utils = trpcReact.useUtils()
	const [editingState, setEditingState] = useState(false)
	const editing = editingProp ?? editingState
	const setEditing = (next: boolean) => {
		setEditingState(next)
		onEditingChange?.(next)
	}

	// The label is all a name is until it is edited: everything the field
	// needs (everyone's names, to offer a merge; the changes it can make) is
	// the field's, and is not set up under every face in a grid of them.
	// Where nobody has listed everyone yet (a photo's own panel), they are
	// asked for as the name is come to: the field wants them by its first Enter.
	const expectEdit = () => {
		if (!utils.photos.people.list.getData({hidden: false})) void utils.photos.people.list.prefetch({hidden: false})
	}
	if (!editing)
		return (
			<button
				type='button'
				onPointerEnter={expectEdit}
				onFocus={expectEdit}
				onClick={(event) => {
					event.stopPropagation()
					setEditing(true)
				}}
				title={person.name ? t('photos-people.rename') : undefined}
				className={cn(
					'block h-6 max-w-full min-w-0 truncate rounded-md px-1.5 outline-hidden transition-colors hover:bg-white/8 focus-visible:bg-white/8',
					!person.name && 'text-white/40 hover:text-white/75',
					className,
				)}
			>
				{person.name || t('photos-people.add-name')}
			</button>
		)

	return (
		<NameField
			person={person}
			align={align}
			className={className}
			onMerged={onMerged}
			onDone={() => setEditing(false)}
		/>
	)
}

// How long the typing rests before a merge is offered under the field
const OFFER_AFTER_MS = 220

// The name being edited: there from the moment the edit begins, starting
// from the name as it stands, selected and ready to replace
function NameField({
	person,
	align,
	className,
	onMerged,
	onDone,
}: {
	person: Pick<Person, 'id' | 'name'>
	align: 'center' | 'left'
	className?: string
	onMerged?: (intoId: string) => void
	onDone: () => void
}) {
	const {t} = useTranslation()
	const utils = trpcReact.useUtils()
	const {people, isLoading, isError} = usePeople()
	const {renamePerson, mergePeople} = usePeopleActions()
	const prefetchFaces = usePrefetchPersonFaces()
	const [draft, setDraft] = useState(person.name ?? '')
	// Enter has been pressed, and what it means is being found out or asked:
	// the field keeps the name as typed and takes no more of it meanwhile
	const [deciding, setDecidingState] = useState(false)
	// (Known the moment it is so, too: the question takes the focus from the
	// field as it comes up, and the field must not take that for being left)
	const decidingNow = useRef(false)
	const setDeciding = (next: boolean) => {
		decidingNow.current = next
		setDecidingState(next)
	}
	const inputRef = useRef<HTMLInputElement>(null)
	const popoverRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		inputRef.current?.focus()
		inputRef.current?.select()
	}, [])

	// The name they already go by is not a name being given: someone kept
	// separate from a namesake is not asked about them again each time
	const unchanged = draft.trim().toLocaleLowerCase() === (person.name ?? '').trim().toLocaleLowerCase()
	const namesakeAmong = (everyone: readonly Person[]) =>
		unchanged ? undefined : findNamesake(everyone, draft, person.id)
	const namesake = namesakeAmong(people)
	// The field has gone (Escape, the photo it was under moved on from) while
	// something it began was still waiting to hear: what comes back is nobody's
	const gone = useRef(false)
	useEffect(() => {
		gone.current = false
		return () => void (gone.current = true)
	}, [])
	// The name as it stood when the typing last came to rest
	const [rested, setRested] = useState<string>()
	useEffect(() => {
		const resting = setTimeout(() => setRested(draft), OFFER_AFTER_MS)
		return () => clearTimeout(resting)
	}, [draft])
	const offered = namesake !== undefined && rested === draft && !deciding
	// (Their face comes from the list: all a name is given of them is who they are)
	const self = (everyone: readonly Person[]) => everyone.find((other) => other.id === person.id) ?? person
	// The question is likely to be asked: what it shows of them is on its way before it is
	const namesakeId = namesake?.id
	useEffect(() => {
		if (namesakeId === undefined) return
		const joining = people.find((other) => other.id === person.id)
		if (joining) prefetchFaces(joining)
		// (Once for each person the name turns out to be)
	}, [namesakeId])

	const failed = () => toast.error(t('photos-selection.failed'), {area: 'photos'})
	const rename = () => {
		const name = draft.trim()
		onDone()
		if (name !== (person.name ?? '')) renamePerson({id: person.id, name}).catch(failed)
	}
	// Asked first, with the field as it was behind the question: an answer of
	// no comes back to the name still typed and the offer still under it
	const merge = async (into: Person, everyone: readonly Person[] = people) => {
		setDeciding(true)
		if (!(await confirmMerge({people: [self(everyone), into], into: into.id}))) {
			setDeciding(false)
			// Once the question has let go of the focus
			requestAnimationFrame(() => inputRef.current?.focus())
			return
		}
		onDone()
		startMergeFlight({into: into.id, ids: [person.id]})
		mergePeople({into: into.id, ids: [person.id]})
			.then(() => onMerged?.(into.id))
			.catch(() => {
				failMergeFlight()
				failed()
			})
	}
	// Whether anyone already goes by the name can only be said once everyone
	// is known. A name typed before the list has come (a photo's own panel,
	// opened on its own) waits for it sooner than be given twice. Where the
	// list can't be had there is no saying, and no name is given: undefined.
	const everyoneOnceKnown = async () => {
		if (!isLoading && !isError) return people
		setDeciding(true)
		const listed = await utils.photos.people.list.fetch({hidden: false}, {staleTime: 60_000}).catch(() => undefined)
		if (gone.current) return undefined
		setDeciding(false)
		if (!listed) failed()
		return listed
	}
	const enter = async () => {
		if (decidingNow.current) return
		const everyone = await everyoneOnceKnown()
		// (The name stays as typed, to try again)
		if (!everyone) return
		const same = namesakeAmong(everyone)
		if (same) void merge(same, everyone)
		else rename()
	}
	// Leaving the field keeps the name typed, unless someone has it already:
	// that is a question, and walking away from it decides nothing
	const leave = async () => {
		if (decidingNow.current) return
		const everyone = await everyoneOnceKnown()
		if (gone.current) return
		if (!everyone || namesakeAmong(everyone)) onDone()
		else rename()
	}
	// The offer's two buttons are the field's to reach: Tab goes into them and
	// comes back, as if they stood beside it
	const offerButtons = () => [...(popoverRef.current?.querySelectorAll('button') ?? [])]

	return (
		<Popover open={offered}>
			<PopoverAnchor asChild>
				<input
					ref={inputRef}
					value={draft}
					readOnly={deciding}
					aria-busy={deciding || undefined}
					onChange={(event) => setDraft(event.target.value)}
					onClick={(event) => event.stopPropagation()}
					onKeyDown={(event) => {
						// The grid and the sheet both listen for keys; these are the field's
						event.stopPropagation()
						// While an input method is composing, Enter picks a candidate and
						// Escape drops one: neither is the field's. (Safari says the key
						// that ends a composition is not composing, but gives it this code.)
						if (event.nativeEvent.isComposing || event.keyCode === 229) return
						if (event.key === 'Enter') {
							// The question it may ask takes the focus, to its Cancel: left
							// to run its course, this same Enter would go on to press that
							event.preventDefault()
							// (A key held down is one Enter)
							if (!event.repeat) void enter()
						} else if (event.key === 'Escape') onDone()
						else if (event.key === 'Tab' && offered) {
							const buttons = offerButtons()
							const to = event.shiftKey ? buttons.at(-1) : buttons[0]
							if (!to) return
							event.preventDefault()
							to.focus()
						}
					}}
					onBlur={(event) => {
						// Another window looked at is not the name left: it is still being typed
						if (!document.hasFocus()) return
						// Into the merge offer is not away from the name
						if (popoverRef.current?.contains(event.relatedTarget)) return
						void leave()
					}}
					placeholder={t('photos-people.name-placeholder')}
					aria-label={t('photos-people.name-placeholder')}
					maxLength={100}
					autoComplete='off'
					spellCheck={false}
					className={cn(
						'block h-6 w-full min-w-0 rounded-md bg-white/10 px-1.5 ring-1 ring-white/20 outline-hidden placeholder:font-normal placeholder:text-white/35',
						align === 'center' && 'text-center',
						// (Waiting to hear who everyone is: the name is held, not lost)
						deciding && 'cursor-progress text-white/60',
						className,
					)}
				/>
			</PopoverAnchor>
			{offered && namesake && (
				<PopoverContent
					ref={popoverRef}
					align={align === 'center' ? 'center' : 'start'}
					sideOffset={8}
					onOpenAutoFocus={(event) => event.preventDefault()}
					onCloseAutoFocus={(event) => event.preventDefault()}
					onKeyDown={(event) => {
						// (As the field's are: not the grid's, not the sheet's)
						event.stopPropagation()
						const buttons = offerButtons()
						const at = buttons.indexOf(event.target as HTMLButtonElement)
						// Past either end of the offer is the field again, and so is Escape
						const back =
							event.key === 'Escape' || (event.key === 'Tab' && (event.shiftKey ? at === 0 : at === buttons.length - 1))
						if (back) {
							event.preventDefault()
							inputRef.current?.focus()
						}
					}}
					onBlur={(event) => {
						if (!document.hasFocus()) return
						const to = event.relatedTarget
						// From the offer to anywhere but the field, or the rest of the offer, is the name left
						if (to !== inputRef.current && !popoverRef.current?.contains(to)) void leave()
					}}
					// (A long name gives way before the offer leaves the screen, and on the
					// narrowest of phones so does the face: the question that follows shows it)
					className='flex w-auto max-w-[calc(100vw-1rem)] items-center gap-2.5 rounded-full py-1.5 pr-1.5 pl-1.5 max-[359px]:pl-3.5'
				>
					{/* Large enough to be sure it is them: a merge cannot be undone */}
					<PersonAvatar person={namesake} size={36} className='max-[359px]:hidden' />
					<span className='min-w-0 truncate text-13 text-white/90'>
						{t('photos-people.merge-with', {name: namesake.name})}
					</span>
					{/* What Enter in the field does, and so the one that stands out */}
					<button
						type='button'
						onClick={() => void merge(namesake)}
						className='shrink-0 rounded-full bg-white/90 px-2.5 py-1 text-12 font-medium text-black outline-hidden transition-colors hover:bg-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60'
					>
						{t('photos-people.merge')}
					</button>
					<button
						type='button'
						onClick={rename}
						className='shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-12 font-medium whitespace-nowrap text-white/80 outline-hidden transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60'
					>
						{t('photos-people.keep-separate')}
					</button>
				</PopoverContent>
			)}
		</Popover>
	)
}
