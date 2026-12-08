import nodePath from 'node:path'

import BetterSqlite3 from 'better-sqlite3'
import {afterEach, expect, test} from 'vitest'

import EmbeddingsStore from '../files/embeddings-store.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import {migratePhotos} from './migrations.ts'
import {listPeople, mergePeople, PeopleAssigner, renamePerson, setPersonCover, suggestions} from './people.ts'

const temporary = temporaryDirectory()
const cleanup: Array<() => void> = []
const hash = (value: number) => Buffer.from(value.toString(16).padStart(64, '0'), 'hex')
const id = (value: number) => hash(value).toString('hex')
// Whose face one is: everyone looks like themselves and nothing like anyone else
const looksLike = (who: number) => Float32Array.from({length: 512}, (_, index) => (index === who ? 1 : 0))
// A face as the models find it, by how sure they are of it and its side
const face = (who: number, score: number, side: number, atMs?: number) => ({
	box: {x: 0.1, y: 0.1, width: side, height: side},
	score,
	...(atMs === undefined ? {} : {atMs}),
	embedding: looksLike(who),
})

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) close()
	await temporary.destroyRoot()
})

// A library of `photos` and `videos` (by content) with the faces in each,
// seen through the tables People reads: the library's items, what the models
// found, and an account's own people
async function library(contents: Record<number, Array<ReturnType<typeof face>>>) {
	const directory = await temporary.create()
	const durable = new BetterSqlite3(nodePath.join(directory, 'umbrel.db'))
	migratePhotos(durable)
	durable.close()
	const store = new EmbeddingsStore(nodePath.join(directory, 'embeddings.db'))
	for (const [content, faces] of Object.entries(contents)) store.setFaces(hash(Number(content)), faces)
	store.close()
	const database = new BetterSqlite3(':memory:')
	cleanup.push(() => database.close())
	database.prepare('ATTACH DATABASE ? AS umbrel').run(nodePath.join(directory, 'umbrel.db'))
	database.prepare('ATTACH DATABASE ? AS embeddings').run(nodePath.join(directory, 'embeddings.db'))
	database.exec(`
		CREATE TABLE index_roots(owner_id TEXT, kind TEXT);
		INSERT INTO index_roots VALUES ('owner', 'home');
		CREATE TABLE photos_library_items(
			account_id TEXT, root_kind TEXT, content_hash BLOB, width INT, height INT, tint INT, logical_taken_at INT,
			is_hidden INT NOT NULL DEFAULT 0
		);
	`)
	for (const content of Object.keys(contents)) {
		database
			.prepare("INSERT INTO photos_library_items VALUES ('owner', 'home', ?, 400, 300, NULL, ?, 0)")
			.run(hash(Number(content)), Number(content) * 1000)
	}
	const moveTo = (rootKind: 'home' | 'trash', content: number) =>
		database
			.prepare('UPDATE photos_library_items SET root_kind = ? WHERE content_hash = ?')
			.run(rootKind, hash(content))
	// As the writer changes an account's people while a reader holds this connection
	const elsewhere = (sql: string) => {
		const other = new BetterSqlite3(nodePath.join(directory, 'umbrel.db'))
		other.exec(sql)
		other.close()
	}
	return {database, moveTo, elsewhere}
}

test('shows someone by their clearest face in a photo that is in the library', async () => {
	const {database, moveTo} = await library({
		1: [face(0, 0.9, 0.2)],
		2: [face(0, 0.9, 0.3)],
		3: [face(0, 0.9, 0.1)],
		// The clearest of all is in a frame of a video, which no still shows
		4: [face(0, 0.99, 0.5, 1000)],
		5: [face(0, 0.95, 0.4)],
	})
	new PeopleAssigner().assign(database, [1, 2, 3, 4, 5].map(hash))
	const cover = () => listPeople(database, 'owner', false).map(({count, cover}) => ({count, cover: cover.itemId}))

	expect(cover()).toEqual([{count: 5, cover: id(5)}])
	expect(listPeople(database, 'owner', false)[0]!.cover).toEqual({
		itemId: id(5),
		face: {x: 0.1, y: 0.1, width: 0.4, height: 0.4},
		width: 400,
		height: 300,
	})
	// In the trash, a picture stands for nobody: the next clearest does
	moveTo('trash', 5)
	expect(cover()).toEqual([{count: 4, cover: id(2)}])
	moveTo('home', 5)
	// Nor does a hidden one, which isn't counted either
	const hide = (hidden: boolean) =>
		database
			.prepare('UPDATE photos_library_items SET is_hidden = ? WHERE content_hash = ?')
			.run(Number(hidden), hash(5))
	hide(true)
	expect(cover()).toEqual([{count: 4, cover: id(2)}])
	hide(false)

	// The picture the user chose stands for them instead, while they are in a
	// still of it
	const person = listPeople(database, 'owner', false)[0]!.id
	setPersonCover(database, 'owner', person, hash(3))
	expect(cover()).toEqual([{count: 5, cover: id(3)}])
	setPersonCover(database, 'owner', person, hash(4))
	expect(cover()).toEqual([{count: 5, cover: id(5)}])
	moveTo('trash', 3)
	setPersonCover(database, 'owner', person, hash(3))
	expect(cover()).toEqual([{count: 4, cover: id(5)}])
})

test('gives faces placed with nothing kept beside them theirs when their content is read again', async () => {
	const {database} = await library({
		1: [face(0, 0.9, 0.2), face(1, 0.9, 0.2)],
		2: [face(0, 0.9, 0.3), face(1, 0.9, 0.1)],
		3: [face(0, 0.9, 0.1), face(1, 0.9, 0.3)],
		4: [face(0, 0.99, 0.5, 1000)],
	})
	const contents = [1, 2, 3, 4].map(hash)
	const assigner = new PeopleAssigner()
	expect(assigner.assign(database, contents).changed).toEqual(['owner'])
	const placed = () =>
		database
			.prepare('SELECT lower(hex(content_hash)) AS item, face, clarity, at_ms FROM umbrel.photos_faces')
			.all() as Array<{item: string; face: number; clarity: number | null; at_ms: number | null}>
	const covers = () => listPeople(database, 'owner', false).map(({count, cover}) => ({count, cover: cover.itemId}))
	expect(covers()).toEqual([
		{count: 4, cover: id(2)},
		{count: 3, cover: id(3)},
	])
	const faces = placed()
	expect(faces).toContainEqual({item: id(4), face: 0, clarity: 0.99 * 0.5 * 0.5, at_ms: 1000})
	expect(faces).toContainEqual({item: id(3), face: 1, clarity: 0.9 * 0.3 * 0.3, at_ms: null})
	// Placed, and read again: nothing changes
	expect(assigner.assign(database, contents).changed).toEqual([])

	// As faces are that were placed before any of this was kept, where the
	// faces could not be read then: they stand for nobody
	database.exec('UPDATE umbrel.photos_faces SET clarity = NULL, at_ms = NULL')
	expect(listPeople(database, 'owner', false)).toEqual([])
	// One content's faces are gone still, and one face of another's. The rest
	// are found by looking for what is yet to be placed, and given theirs.
	database.prepare('DELETE FROM embeddings.faces WHERE hash = ?').run(hash(2))
	database.prepare('DELETE FROM embeddings.faces WHERE hash = ? AND face = 1').run(hash(1))
	const unassigned = assigner.unassigned(database, 10)
	expect(unassigned.map((hash) => hash.toString('hex'))).toEqual([id(1), id(3), id(4)])
	expect(assigner.assign(database, unassigned).changed).toEqual(['owner'])
	expect(placed()).toEqual(
		faces.map((placed) =>
			placed.item === id(2) || (placed.item === id(1) && placed.face === 1) ? {...placed, clarity: null} : placed,
		),
	)
	expect(covers()).toEqual([
		{count: 4, cover: id(1)},
		{count: 3, cover: id(3)},
	])
	// Nothing is left that can be done: the faces that are gone are not looked for again
	expect(assigner.unassigned(database, 10)).toEqual([])
	expect(assigner.assign(database, contents).changed).toEqual([])
})

test('suggests that someone unnamed is someone named, unless the two are seen together', async () => {
	// Five people who all look like Anna (0). One of them is her; the rest
	// were kept apart from her, as people are when their first faces differ.
	const anna = (score = 0.9, atMs?: number) => face(0, score, 0.2, atMs)
	const {database, moveTo, elsewhere} = await library({
		// Anna
		1: [anna()],
		2: [anna()],
		3: [anna()],
		// ... seen again, on other days
		5: [anna()],
		6: [anna()],
		7: [anna(0.95)],
		// A video she is in at one moment, and two others at other moments
		10: [anna(0.9, 5000), anna(0.9, 1000), anna(0.9, 2000), anna(0.8, 5000), anna(0.7, 5000)],
		11: [anna()],
		12: [anna()],
		13: [anna()],
		14: [anna(0.8)],
	})
	const person = (name: string) => {
		database.prepare("INSERT INTO umbrel.photos_people(id, account_id, created_at) VALUES (?, 'owner', 1)").run(name)
		return (content: number, face = 0) => {
			const found = database
				.prepare('SELECT score * width * height AS clarity, at_ms FROM embeddings.faces WHERE hash = ? AND face = ?')
				.get(hash(content), face) as {clarity: number; at_ms: number | null}
			database
				.prepare("INSERT INTO umbrel.photos_faces VALUES ('owner', ?, ?, ?, ?, ?)")
				.run(hash(content), face, name, found.clarity, found.at_ms)
		}
	}
	const her = person('anna')
	for (const content of [1, 2, 3]) her(content)
	her(10, 0)
	renamePerson(database, 'owner', 'anna', 'Anna')
	const again = person('again')
	for (const content of [5, 6, 7]) again(content)
	// In the video with her, but never in the same frame
	const before = person('before')
	before(10, 1)
	before(10, 2)
	before(11)
	before(14)
	// Beside her in a frame: someone else, however alike
	const beside = person('beside')
	beside(10, 3)
	beside(12)
	beside(13)

	expect(
		suggestions(database, 'owner').map(({person, candidate}) => ({
			person,
			candidate: candidate.id,
			faces: candidate.faces.map(({itemId}) => itemId),
		})),
	).toEqual([
		// Her clearest stills, the clearest first
		{person: {id: 'anna', name: 'Anna'}, candidate: 'again', faces: [id(7), id(5), id(6)]},
		{person: {id: 'anna', name: 'Anna'}, candidate: 'before', faces: [id(11), id(14)]},
	])

	// Votes are counted once and kept until either file they are counted from
	// is written to. In the trash, someone's pictures are nobody's, and back
	// out of it they are theirs, with the votes as they were (here, where
	// moving a picture writes to neither). Without it they are in one video and
	// one picture: too few to be someone, however many frames of the video they
	// are in.
	const suggested = () => suggestions(database, 'owner').map(({candidate}) => candidate.id)
	moveTo('trash', 11)
	expect(suggested()).toEqual(['again'])
	moveTo('home', 11)
	expect(suggested()).toEqual(['again', 'before'])
	// A face the writer has placed since is counted, though: one of theirs in
	// the frame she is in, and they are no longer her
	elsewhere(`INSERT INTO photos_faces VALUES ('owner', x'${id(10)}', 4, 'again', 0.7 * 0.2 * 0.2, 5000)`)
	expect(suggested()).toEqual(['before'])
	elsewhere(`DELETE FROM photos_faces WHERE content_hash = x'${id(10)}' AND face = 4`)
	expect(suggested()).toEqual(['again', 'before'])
	// Named, someone is no longer anyone's suggestion
	renamePerson(database, 'owner', 'again', 'Hanna')
	expect(suggested()).toEqual(['before'])
	// ... and so is whoever the user says is not them
	elsewhere("INSERT INTO photos_people_dismissed(person_id, candidate_id) VALUES ('anna', 'before')")
	expect(suggested()).toEqual([])
})

test('takes apart someone merged by mistake, placing only their faces again', async () => {
	const {database} = await library({
		// Anna, with Carl beside her in three
		1: [face(0, 0.9, 0.3), face(2, 0.9, 0.2)],
		2: [face(0, 0.9, 0.3), face(2, 0.9, 0.2)],
		3: [face(0, 0.9, 0.3), face(2, 0.9, 0.2)],
		4: [face(0, 0.9, 0.3)],
		// Ben
		5: [face(1, 0.9, 0.3)],
		6: [face(1, 0.9, 0.3)],
		7: [face(1, 0.9, 0.3)],
		// Carl beside his reflection, which was someone else from the start
		8: [face(2, 0.9, 0.3), face(2, 0.9, 0.1)],
		// Ben again, not seen until later
		9: [face(1, 0.9, 0.3)],
	})
	const assigner = new PeopleAssigner()
	assigner.assign(database, [1, 2, 3, 4, 5, 6, 7, 8].map(hash))
	const people = () =>
		database
			.prepare(
				`SELECT person.id, person.name, COUNT(*) AS faces FROM umbrel.photos_people AS person
				JOIN umbrel.photos_faces AS assigned ON assigned.person_id = person.id
				GROUP BY person.id ORDER BY faces DESC, person.created_at`,
			)
			.all() as Array<{id: string; name: string | null; faces: number}>
	const whose = (content: number, face = 0) =>
		database
			.prepare('SELECT person_id FROM umbrel.photos_faces WHERE content_hash = ? AND face = ?')
			.pluck()
			.get(hash(content), face) as string
	const [anna, carl, ben, reflection] = [whose(4), whose(8), whose(5), whose(8, 1)]
	expect(people().map(({faces}) => faces)).toEqual([4, 4, 3, 1])
	renamePerson(database, 'owner', anna, 'Anna')
	renamePerson(database, 'owner', carl, 'Carl')
	mergePeople(database, 'owner', anna, [ben, reflection])
	assigner.forget('owner')
	expect(people()).toEqual([
		{id: anna, name: 'Anna', faces: 8},
		{id: carl, name: 'Carl', faces: 4},
	])

	// Nobody of that account to take apart
	expect(assigner.unmerge(database, 'owner', 'nobody')).toBeUndefined()
	expect(assigner.unmerge(database, 'someone-else', anna)).toBeUndefined()
	expect(people()).toHaveLength(2)

	// She is gone, with her name. Her faces are who they look like again: two
	// new people, and the reflection, who is not Carl a second time in a
	// picture he is in. Carl is as he was.
	expect(assigner.unmerge(database, 'owner', anna)).toEqual([])
	expect(people().map(({id, ...person}) => ({...person, same: id === carl}))).toEqual([
		{name: 'Carl', faces: 4, same: true},
		{name: null, faces: 4, same: false},
		{name: null, faces: 3, same: false},
		{name: null, faces: 1, same: false},
	])
	expect(database.prepare('SELECT COUNT(*) FROM umbrel.photos_faces WHERE person_id IS NULL').pluck().get()).toBe(0)

	// What is seen next joins the people her faces became
	assigner.assign(database, [hash(9)])
	expect(people().map(({faces}) => faces)).toEqual([4, 4, 4, 1])

	// Someone joining a person whose photos are hidden is to be hidden too
	const [first, second] = people().flatMap(({id, faces}) => (id !== carl && faces === 4 ? [id] : []))
	mergePeople(database, 'owner', first, [second])
	assigner.forget('owner')
	database.prepare('UPDATE umbrel.photos_people SET hides_photos = 1 WHERE id = ?').run(carl)
	database
		.prepare('UPDATE umbrel.photos_faces SET person_id = ? WHERE content_hash = ? AND face = 1')
		.run(first, hash(1))
	const hidden = assigner.unmerge(database, 'owner', first)!
	expect(hidden.map((hash) => hash.toString('hex'))).toEqual([id(1)])
})
