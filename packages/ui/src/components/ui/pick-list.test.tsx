// @vitest-environment jsdom
import {act, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {PickList, PickListAdd, PickListHeading, PickListName, PickListRow} from './pick-list'
import {SearchablePicker} from './searchable-picker'

vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

describe('pick list', () => {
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
		Element.prototype.scrollIntoView = vi.fn()
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})
	const button = (name: string) =>
		[...document.querySelectorAll('button')].find(
			(element) => element.getAttribute('aria-label') === name || element.textContent === name,
		)!
	const click = (element: Element) => act(async () => (element as HTMLElement).click())

	test('takes a thing off through the button named for it', async () => {
		const onRemove = vi.fn()
		await act(async () =>
			root.render(
				<PickList add={<PickListAdd>Add an app…</PickListAdd>}>
					<PickListRow key='memos' onRemove={() => onRemove('memos')} removeLabel='Remove Memos'>
						<PickListName>Memos</PickListName>
					</PickListRow>
					<PickListRow key='kuma' onRemove={() => onRemove('kuma')} removeLabel='Remove Uptime Kuma'>
						<PickListName>Uptime Kuma</PickListName>
					</PickListRow>
				</PickList>,
			),
		)
		await click(button('Remove Uptime Kuma'))
		expect(onRemove).toHaveBeenCalledExactlyOnceWith('kuma')
	})

	test('a row without a way to remove it has no button', async () => {
		await act(async () =>
			root.render(
				<PickList>
					<PickListRow key='memos' trailing={<span>Some data excluded</span>}>
						<PickListName>Memos</PickListName>
					</PickListRow>
				</PickList>,
			),
		)
		expect(container.querySelector('button')).toBeNull()
		expect(container.textContent).toBe('MemosSome data excluded')
	})

	test('the add row runs its action, and not while disabled', async () => {
		const onAdd = vi.fn()
		await act(async () => root.render(<PickList add={<PickListAdd onClick={onAdd}>Share a folder…</PickListAdd>} />))
		await click(button('Share a folder…'))
		expect(onAdd).toHaveBeenCalledOnce()

		await act(async () =>
			root.render(
				<PickList
					add={
						<PickListAdd onClick={onAdd} disabled>
							Share a folder…
						</PickListAdd>
					}
				/>,
			),
		)
		await click(button('Share a folder…'))
		expect(onAdd).toHaveBeenCalledOnce()
	})

	test('the add row opens a picker it is the trigger of', async () => {
		const onSelect = vi.fn()
		await act(async () =>
			root.render(
				<PickList
					add={
						<SearchablePicker
							placeholder='Search'
							items={[{value: 'memos', label: 'Memos'}]}
							onSelect={onSelect}
							align='start'
						>
							<PickListAdd>Share an app…</PickListAdd>
						</SearchablePicker>
					}
				/>,
			),
		)
		const add = button('Share an app…')
		expect(add.getAttribute('aria-expanded')).toBe('false')
		await click(add)
		expect(add.getAttribute('aria-expanded')).toBe('true')
		await click(document.querySelector('[role="option"]')!)
		expect(onSelect).toHaveBeenCalledExactlyOnceWith('memos')
	})

	test('taking a thing off from the keyboard leaves focus on its neighbour, then on the add row', async () => {
		const Apps = () => {
			const [apps, setApps] = useState(['Memos', 'Jellyfin', 'Plex'])
			return (
				<PickList add={<PickListAdd>Add an app…</PickListAdd>}>
					{apps.map((app) => (
						<PickListRow
							key={app}
							onRemove={() => setApps((apps) => apps.filter((other) => other !== app))}
							removeLabel={`Remove ${app}`}
						>
							<PickListName>{app}</PickListName>
						</PickListRow>
					))}
				</PickList>
			)
		}
		await act(async () => root.render(<Apps />))

		// The one after takes its place
		button('Remove Jellyfin').focus()
		await click(button('Remove Jellyfin'))
		expect(document.activeElement).toBe(button('Remove Plex'))

		// The last has only the one before, and not the one still closing
		await click(button('Remove Plex'))
		expect(document.activeElement).toBe(button('Remove Memos'))

		// With no other thing left there is the row to add with
		await click(button('Remove Memos'))
		expect(document.activeElement).toBe(button('Add an app…'))
	})

	test('a button that can’t be used just now does nothing, and can still hold focus', async () => {
		const onRemove = vi.fn()
		await act(async () =>
			root.render(
				<PickList add={<PickListAdd disabled>Add an app…</PickListAdd>}>
					<PickListRow key='memos' onRemove={onRemove} removeLabel='Remove Memos' removeDisabled>
						<PickListName>Memos</PickListName>
					</PickListRow>
				</PickList>,
			),
		)
		await click(button('Remove Memos'))
		expect(onRemove).not.toHaveBeenCalled()
		for (const name of ['Remove Memos', 'Add an app…']) {
			expect(button(name).getAttribute('aria-disabled')).toBe('true')
			button(name).focus()
			expect(document.activeElement).toBe(button(name))
		}
	})

	test('says what covers the whole set above its rows', async () => {
		await act(async () => root.render(<PickList note='All apps are shared' />))
		expect(container.textContent).toBe('All apps are shared')
		// Alone in the card, the note has nothing to be ruled off from
		expect(container.querySelector('p')!.className).not.toContain('border-b')
	})

	test('heads the set with its title, what it means, and a control for all of it', async () => {
		await act(async () =>
			root.render(
				<PickListHeading title='Apps' description='Agents control these' action={<button>All apps</button>} />,
			),
		)
		expect(container.querySelector('h3')!.textContent).toBe('Apps')
		expect(container.querySelector('p')!.textContent).toBe('Agents control these')
		expect(button('All apps')).toBeTruthy()
	})
})
