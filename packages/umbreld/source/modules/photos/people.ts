import {randomUUID} from 'node:crypto'

import type {Database} from 'better-sqlite3'

import {faceEmbedding} from '../files/embeddings-store.ts'

import type {PhotoPerson, PhotoPersonFace, PhotoPersonSuggestion} from './types.ts'

// People are the faces of a library gathered by who they are. The faces
// themselves, where each is and the embedding that tells one person's from
// another's, are in the embeddings database beside what the models made of
// everything else (see ../files/embeddings-store.ts). Who each face belongs
// to, and every person's name, cover and the user's corrections, are an
// account's own and kept with its albums in umbrel.db.
//
// A face is given to someone once, when it is first seen, and never moved by
// recognition afterwards: whoever a person is stays put under the user. It
// joins the person whose faces it resembles most, when it resembles them
// enough, and otherwise becomes someone new. That is strict on purpose. Being
// strict splits one person in two now and then, which a merge repairs and
// `suggestions` offers; mixing two people into one cannot be repaired without
// going through every picture.
//
// Two things about a face are kept beside who it belongs to, copied from the
// face when it is placed and never changing after: how clear it is (how sure
// the detector is of it, times how much of the picture it fills) and, for a
// face in a video, when in it. Someone's clearest faces are then the first
// few of an index, and telling who is in a frame together reads no face.
// The faces themselves each carry a 2 KB embedding, and going to them for
// every face of every person made listing people take seconds. A face that
// has neither yet (its content gone, and its faces with it, when they were
// first kept) stands for nobody until its faces are there again.
//
// A person is hidden in two ways that have nothing to do with each other.
// `is_hidden` keeps their face out of People and leaves the library as it is.
// `hides_photos` keeps everything they are in in Hidden (see repository.ts
// setPeoplePhotosHidden): what they are in when it is set, and what they are
// recognised in afterwards, as their face is placed. That is once for each
// content, so what the user brings back by hand stays back.
//
// The similarities are cosines between buffalo_l (ArcFace) embeddings, where
// pictures of one person mostly score 0.4 to 0.8 and of two people rarely
// above 0.25. They were set by matching, on the same pairs of faces, the
// rates at which an earlier model's thresholds joined and kept apart people.
//
// A face joins a person whose average face it resembles this much:
const SAME_PERSON = 0.38
// and one who has only been seen a few times this much. With little to go on
// an average is one or two faces, and whoever joins it shapes who it becomes.
const SAME_NEW_PERSON = 0.46
// A person is someone seen at least this often, in at least this many
// pictures. A video is looked at in several frames, and whoever is in a few
// of them has still only been seen once. Everyone seen less is a stranger in
// the background, kept but not shown.
const MIN_FACES = 3
const MIN_ITEMS = 3
// What the detector is this unsure of, or finds this small, is too often not
// a face or too little of one to tell whose: it belongs to nobody
const MIN_FACE_SCORE = 0.6
const MIN_FACE_SIDE = 0.02
// How many of a suggested person's faces are shown to judge by
const SUGGESTION_FACES = 4
// and how many of their faces, the clearest, vote on who they are. More adds
// nothing but time.
const SUGGESTION_VOTERS = 48
// Two who are in more than this share of the smaller one's pictures together
// are two people. On a library of 42,000 photos the four largest groups that
// were the named person seen again (1,671 to 562 pictures, 43 to 48 of 48
// votes each) shared 1.5% to 3.5% of their pictures with them, and none was
// offered while any shared picture ruled it out.
const MAX_TOGETHER_SHARE = 0.05

// What the user can change about their people. Items are given by id.
export type PeopleChange =
	| {type: 'rename'; id: string; name: string}
	| {type: 'setHidden'; id: string; hidden: boolean}
	| {type: 'setCover'; id: string; itemId?: string}
	| {type: 'merge'; into: string; ids: string[]}
	| {type: 'unmerge'; id: string}
	| {type: 'removeItems'; id: string; itemIds: string[]}
	| {type: 'dismissSuggestion'; id: string; candidateId: string}

// Faces are only found where the models are installed. Elsewhere there is
// nowhere to look for them, and nobody to list.
export function facesAvailable(database: Database) {
	return (
		database.prepare("SELECT 1 FROM pragma_database_list WHERE name = 'embeddings'").get() !== undefined &&
		database.prepare("SELECT 1 FROM embeddings.sqlite_master WHERE name = 'faces'").get() !== undefined
	)
}

type Average = {sum: Float32Array; faces: number}

// Summed four abreast. One sum waits for itself between every two numbers,
// which made this half as fast, and it is run for every voter with every
// named person (see votesOf).
function dot(first: Float32Array, second: Float32Array) {
	let a = 0
	let b = 0
	let c = 0
	let d = 0
	const length = second.length
	let index = 0
	for (; index + 3 < length; index += 4) {
		a += first[index] * second[index]
		b += first[index + 1] * second[index + 1]
		c += first[index + 2] * second[index + 2]
		d += first[index + 3] * second[index + 3]
	}
	for (; index < length; index++) a += first[index] * second[index]
	return a + b + (c + d)
}

function similarity(face: Float32Array, {sum}: Average) {
	let dot = 0
	let length = 0
	for (let index = 0; index < sum.length; index++) {
		dot += face[index] * sum[index]
		length += sum[index] * sum[index]
	}
	return dot / Math.sqrt(length) || 0
}

function add(average: Average, face: Float32Array) {
	for (let index = 0; index < face.length; index++) average.sum[index] += face[index]
	average.faces++
}

// Every person of an account with the average of their faces, or only
// those with a `named` person: every face averaged is its embedding read
function averages(database: Database, accountId: string, named = false) {
	const people = new Map<string, Average>()
	const faces = database
		.prepare(
			named
				? `SELECT assigned.person_id AS personId, face.embedding FROM umbrel.photos_people AS person
					JOIN umbrel.photos_faces AS assigned ON assigned.person_id = person.id
					JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
					WHERE person.account_id = ? AND person.name IS NOT NULL`
				: `SELECT assigned.person_id AS personId, face.embedding FROM umbrel.photos_faces AS assigned
					JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
					WHERE assigned.account_id = ? AND assigned.person_id IS NOT NULL`,
		)
		.iterate(accountId) as Iterable<{personId: string; embedding: Buffer}>
	for (const {personId, embedding} of faces) {
		const face = faceEmbedding(embedding)
		const average = people.get(personId)
		if (average) add(average, face)
		else people.set(personId, {sum: face, faces: 1})
	}
	return people
}

// Gives the faces of contents to people, for every account that has the
// content in its library and has not placed its faces yet. The writer keeps
// one of these: it holds each account's people as averages between calls.
export class PeopleAssigner {
	#accounts = new Map<string, Map<string, Average>>()

	// After a merge or a correction the averages are no longer whose they were
	forget(accountId: string) {
		this.#accounts.delete(accountId)
	}

	forgetAll() {
		this.#accounts.clear()
	}

	// Resolves to the accounts whose people changed, and to what was placed
	// just now in front of someone whose photos are hidden, by account
	assign(database: Database, hashes: Buffer[]) {
		const accounts = database.prepare("SELECT DISTINCT owner_id FROM index_roots WHERE kind = 'home'").pluck().all()
		const hides = database
			.prepare(
				`SELECT EXISTS (SELECT 1 FROM umbrel.photos_faces AS assigned
					JOIN umbrel.photos_people AS person ON person.id = assigned.person_id
					WHERE assigned.account_id = ? AND assigned.content_hash = ? AND person.hides_photos = 1)`,
			)
			.pluck()
		const changed = new Set<string>()
		const toHide = new Map<string, Buffer[]>()
		for (const hash of hashes) {
			for (const accountId of accounts as string[]) {
				const assigned = this.#assignContent(database, accountId, hash)
				if (assigned) changed.add(accountId)
				if (assigned !== 'placed' || !hides.get(accountId, hash)) continue
				const hidden = toHide.get(accountId)
				if (hidden) hidden.push(hash)
				else toHide.set(accountId, [hash])
			}
		}
		return {changed: [...changed], toHide}
	}

	// Contents with faces that an account has in its library and has not
	// placed: the ones missed when a model finished while nobody was told, or
	// that arrived in a second account after the first. And the ones it has
	// placed with nothing kept beside a face that is there to copy it from:
	// placed before any of that was kept, when the faces could not be read.
	unassigned(database: Database, limit: number) {
		return database
			.prepare(
				`SELECT DISTINCT item.content_hash FROM photos_library_items AS item
				WHERE item.root_kind = 'home'
					AND EXISTS (SELECT 1 FROM embeddings.faces AS face WHERE face.hash = item.content_hash)
					AND (
						NOT EXISTS (SELECT 1 FROM umbrel.photos_faces AS assigned
							WHERE assigned.account_id = item.account_id AND assigned.content_hash = item.content_hash)
						OR EXISTS (SELECT 1 FROM umbrel.photos_faces AS assigned
							JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
							WHERE assigned.account_id = item.account_id AND assigned.content_hash = item.content_hash
								AND assigned.clarity IS NULL)
					)
				LIMIT ?`,
			)
			.pluck()
			.all(limit) as Buffer[]
	}

	// Resolves to whether its faces were placed, or ones placed before were
	// given what is kept beside them
	#assignContent(database: Database, accountId: string, hash: Buffer): 'placed' | 'described' | undefined {
		const inLibrary = database
			.prepare("SELECT 1 FROM photos_library_items WHERE account_id = ? AND content_hash = ? AND root_kind = 'home'")
			.get(accountId, hash)
		const placed = database
			.prepare('SELECT 1 FROM umbrel.photos_faces WHERE account_id = ? AND content_hash = ? LIMIT 1')
			.get(accountId, hash)
		if (!inLibrary) return
		// Placed already. Those of its faces placed while there was nothing to
		// copy from (see the migration that added what is kept beside them) are
		// given theirs, now that there is.
		if (placed) {
			const described =
				database
					.prepare(
						`UPDATE umbrel.photos_faces SET (clarity, at_ms) = (
							SELECT face.score * face.width * face.height, face.at_ms FROM embeddings.faces AS face
							WHERE face.hash = photos_faces.content_hash AND face.face = photos_faces.face
						)
						WHERE account_id = ? AND content_hash = ? AND clarity IS NULL AND EXISTS (
							SELECT 1 FROM embeddings.faces AS face
							WHERE face.hash = photos_faces.content_hash AND face.face = photos_faces.face
						)`,
					)
					.run(accountId, hash).changes > 0
			return described ? 'described' : undefined
		}
		const faces = database
			.prepare(
				'SELECT face, at_ms AS atMs, width, height, score, embedding FROM embeddings.faces WHERE hash = ? ORDER BY face',
			)
			.all(hash) as Array<{
			face: number
			atMs: number | null
			width: number
			height: number
			score: number
			embedding: Buffer
		}>
		if (faces.length === 0) return
		let people = this.#accounts.get(accountId)
		if (!people) this.#accounts.set(accountId, (people = averages(database, accountId)))
		const insert = database.prepare(
			`INSERT INTO umbrel.photos_faces(account_id, content_hash, face, person_id, clarity, at_ms)
			VALUES (?, ?, ?, ?, ?, ?)`,
		)
		// Nobody is in one picture twice: the faces of one photo, or of one frame
		// of a video, are different people
		const taken = new Map<number | null, Set<string>>()
		for (const {face, atMs, width, height, score, embedding} of faces) {
			const place = (personId: string | null) =>
				insert.run(accountId, hash, face, personId, score * width * height, atMs)
			if (score < MIN_FACE_SCORE || Math.min(width, height) < MIN_FACE_SIDE) {
				place(null)
				continue
			}
			const here = taken.get(atMs) ?? new Set()
			taken.set(atMs, here)
			const personId = this.#join(database, accountId, people, here, faceEmbedding(embedding))
			here.add(personId)
			place(personId)
		}
		return 'placed'
	}

	// Whose a face is: the person among `people` it resembles most, when it
	// resembles them enough and they are not one of those `here` already, and
	// otherwise someone new
	#join(database: Database, accountId: string, people: Map<string, Average>, here: Set<string>, face: Float32Array) {
		let personId: string | undefined
		let best = 0
		for (const [candidateId, average] of people) {
			if (here.has(candidateId)) continue
			const likeness = similarity(face, average)
			if (likeness > best && likeness >= (average.faces < MIN_FACES ? SAME_NEW_PERSON : SAME_PERSON)) {
				best = likeness
				personId = candidateId
			}
		}
		if (personId) {
			add(people.get(personId)!, face)
		} else {
			personId = randomUUID()
			database
				.prepare('INSERT INTO umbrel.photos_people(id, account_id, created_at) VALUES (?, ?, ?)')
				.run(personId, accountId, Date.now())
			people.set(personId, {sum: face, faces: 1})
		}
		return personId
	}

	// Takes a person apart: someone two people were merged into by mistake.
	// Which of their faces were whose is not kept, so each is placed again as
	// when it was first seen, the clearest first, among everyone else and one
	// another. The person goes, with their name, and their faces are with
	// whoever they resemble or in new people to name and merge. Nobody else's
	// faces move. Resolves to what was placed in front of someone whose photos
	// are hidden, or to nothing when there is no such person.
	unmerge(database: Database, accountId: string, id: string) {
		const faces = database
			.prepare(
				`SELECT assigned.content_hash AS hash, assigned.face, assigned.at_ms AS atMs, face.embedding
				FROM umbrel.photos_faces AS assigned
				JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
				WHERE assigned.account_id = ? AND assigned.person_id = ?
				ORDER BY assigned.clarity DESC, assigned.content_hash, assigned.face`,
			)
			.all(accountId, id) as Array<{hash: Buffer; face: number; atMs: number | null; embedding: Buffer}>
		const removed = database
			.prepare('DELETE FROM umbrel.photos_people WHERE id = ? AND account_id = ?')
			.run(id, accountId).changes
		if (removed === 0) return
		// Their faces belong to nobody from here, and the ones that are not there
		// to be read stay that way
		database
			.prepare('UPDATE umbrel.photos_faces SET person_id = NULL WHERE account_id = ? AND person_id = ?')
			.run(accountId, id)
		// Everyone else, worked out afresh and not kept: none of this is written
		// down until the write it is part of is
		this.#accounts.delete(accountId)
		const people = averages(database, accountId)
		// Who is in the same photo, or the same frame of a video, already
		const beside = database
			.prepare(
				`SELECT person_id FROM umbrel.photos_faces
				WHERE account_id = ? AND content_hash = ? AND at_ms IS ? AND person_id IS NOT NULL`,
			)
			.pluck()
		const place = database.prepare(
			'UPDATE umbrel.photos_faces SET person_id = ? WHERE account_id = ? AND content_hash = ? AND face = ?',
		)
		const hides = database.prepare('SELECT hides_photos FROM umbrel.photos_people WHERE id = ?').pluck()
		const toHide: Buffer[] = []
		for (const {hash, face, atMs, embedding} of faces) {
			const here = new Set(beside.all(accountId, hash, atMs) as string[])
			const personId = this.#join(database, accountId, people, here, faceEmbedding(embedding))
			place.run(personId, accountId, hash, face)
			if (hides.get(personId)) toHide.push(hash)
		}
		return toHide
	}
}

type PersonRow = {
	id: string
	name: string | null
	is_hidden: number
	cover_content_hash: Buffer | null
	count: number
	taken_from: number | null
	taken_to: number | null
}

// The faces of a person that can stand for them, clearest first: a face in a
// photo, since a video's is in a frame that no still of the video shows.
//
// Their faces are gone through from the clearest (photos_faces_by_clarity)
// and no further than the first `limit` that are in the library, in that
// order of tables whatever the planner makes of them: only the faces shown
// are read. `inContent` is for their faces in one content, which are few
// (the `+` keeps the planner off the rest of the person's). With `hidden`
// they are the faces in what is hidden, and otherwise none of those.
function clearestFaces(database: Database, {inContent = false, hidden = false} = {}) {
	const faces = database.prepare(
		`SELECT lower(hex(item.content_hash)) AS itemId, face.x, face.y, face.width AS faceWidth, face.height AS faceHeight,
			item.width, item.height, item.tint
		FROM umbrel.photos_faces AS assigned
		CROSS JOIN photos_library_items AS item ON item.account_id = assigned.account_id
			AND item.content_hash = assigned.content_hash AND item.root_kind = 'home' AND item.is_hidden = ${Number(hidden)}
		CROSS JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
		WHERE assigned.account_id = ? AND ${inContent ? '+' : ''}assigned.person_id = ?
			${inContent ? 'AND assigned.content_hash = ?' : ''}
			AND assigned.at_ms IS NULL AND assigned.clarity IS NOT NULL
		ORDER BY assigned.clarity DESC LIMIT ?`,
	)
	return (accountId: string, personId: string, limit: number, hash?: Buffer) => {
		const rows = faces.all(accountId, personId, ...(inContent ? [hash] : []), limit) as Array<{
			itemId: string
			x: number
			y: number
			faceWidth: number
			faceHeight: number
			width: number
			height: number
			tint: number | null
		}>
		return rows.map(
			({itemId, x, y, faceWidth, faceHeight, width, height, tint}): PhotoPersonFace => ({
				itemId,
				face: {x, y, width: faceWidth, height: faceHeight},
				width,
				height,
				...(tint === null ? {} : {tint}),
			}),
		)
	}
}

// An account's people, the ones in the most pictures first. Someone unnamed
// is only listed once they have been seen often enough to be someone.
// `hidden` lists the ones kept out of People.
export function listPeople(database: Database, accountId: string, hidden: boolean): PhotoPerson[] {
	return peopleWhere(database, accountId, {
		sql: `person.is_hidden = ${Number(hidden)}`,
		enough: ENOUGH_SEEN,
	})
}

// The people whose photos have been hidden, by their faces in what is hidden:
// this is where that is taken back. Only them, however little they have been
// seen, and not everyone who happens to be in something hidden by hand.
export function listHiddenPeople(database: Database, accountId: string): PhotoPerson[] {
	return peopleWhere(database, accountId, {
		sql: 'person.hides_photos = 1',
		enough: 'TRUE',
		hidden: true,
	})
}

const ENOUGH_SEEN = `person.name IS NOT NULL OR (COUNT(*) >= ${MIN_FACES} AND count >= ${MIN_ITEMS})`

function peopleWhere(
	database: Database,
	accountId: string,
	{sql, enough, hidden = false}: {sql: string; enough: string; hidden?: boolean},
): PhotoPerson[] {
	const inHidden = Number(hidden)
	const rows = database
		.prepare(
			`SELECT person.id, person.name, person.is_hidden, person.cover_content_hash,
				COUNT(DISTINCT item.content_hash) AS count, MIN(item.logical_taken_at) AS taken_from,
				MAX(item.logical_taken_at) AS taken_to
			FROM umbrel.photos_people AS person
			JOIN umbrel.photos_faces AS assigned ON assigned.person_id = person.id
			JOIN photos_library_items AS item ON item.account_id = person.account_id
				AND item.content_hash = assigned.content_hash AND item.root_kind = 'home' AND item.is_hidden = ${inHidden}
			WHERE person.account_id = ? AND ${sql}
			GROUP BY person.id
			HAVING ${enough}
			ORDER BY person.name IS NULL, count DESC, person.created_at, person.id`,
		)
		.all(accountId) as PersonRow[]
	const people: PhotoPerson[] = []
	const clearest = clearestFaces(database, {hidden})
	const clearestIn = clearestFaces(database, {hidden, inContent: true})
	for (const row of rows) {
		const cover =
			(row.cover_content_hash && clearestIn(accountId, row.id, 1, row.cover_content_hash)[0]) ||
			clearest(accountId, row.id, 1)[0]
		// Someone only ever seen in videos has no face to show yet
		if (!cover) continue
		people.push({
			id: row.id,
			...(row.name === null ? {} : {name: row.name}),
			count: row.count,
			cover,
			isHidden: row.is_hidden === 1,
			...(row.taken_from === null ? {} : {takenFrom: row.taken_from}),
			...(row.taken_to === null ? {} : {takenTo: row.taken_to}),
		})
	}
	return people
}

// Who is in an item, with where the first of each one's faces is
export function peopleOfItem(database: Database, accountId: string, hash: Buffer) {
	const rows = database
		.prepare(
			`SELECT person.id, person.name, face.x, face.y, face.width, face.height
			FROM umbrel.photos_faces AS assigned
			JOIN umbrel.photos_people AS person ON person.id = assigned.person_id
			JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
			WHERE assigned.account_id = ? AND assigned.content_hash = ? AND person.is_hidden = 0
			GROUP BY person.id ORDER BY MIN(assigned.face)`,
		)
		.all(accountId, hash) as Array<{
		id: string
		name: string | null
		x: number
		y: number
		width: number
		height: number
	}>
	return rows.map(({id, name, ...face}) => ({id, ...(name === null ? {} : {name}), face}))
}

// "Is this also Anna?": someone unnamed who looks like someone named seen
// again. Each of the unnamed person's faces votes for the named person whose
// average face it would have joined, had it been compared with theirs. It is
// suggested when one named person takes at least half of the votes and twice
// as many as anyone else, with enough of them, in enough pictures, to be
// someone (the rule an earlier version of search settled on). Never when the
// user has already said no, or when the two are in a picture together more
// than now and then: someone is beside themselves in a mirror, and in a photo
// of a photo. The surest first.
export function suggestions(database: Database, accountId: string): PhotoPersonSuggestion[] {
	const listed = listPeople(database, accountId, false)
	const named = listed.filter((person) => person.name !== undefined)
	const unnamed = listed.filter((person) => person.name === undefined)
	if (named.length === 0 || unnamed.length === 0) return []
	const votes = votesOf(
		database,
		accountId,
		named.map(({id}) => id),
		unnamed.map(({id}) => id),
	)
	const ruledOut = new Set(
		database
			.prepare(
				`SELECT person_id || ' ' || candidate_id FROM umbrel.photos_people_dismissed
				JOIN umbrel.photos_people ON umbrel.photos_people.id = person_id WHERE account_id = ?`,
			)
			.pluck()
			.all(accountId) as string[],
	)
	const counts = new Map(listed.map(({id, count}) => [id, count]))
	const clearest = clearestFaces(database)
	const found: Array<PhotoPersonSuggestion & {share: number}> = []
	for (const candidate of unnamed) {
		const vote = votes.get(candidate.id)
		if (
			!vote ||
			vote.faces < MIN_FACES ||
			vote.items < MIN_ITEMS ||
			vote.faces * 2 < vote.voters ||
			vote.faces < vote.nextFaces * 2 ||
			ruledOut.has(`${vote.personId} ${candidate.id}`) ||
			ruledOut.has(`${candidate.id} ${vote.personId}`) ||
			vote.together > MAX_TOGETHER_SHARE * Math.min(candidate.count, counts.get(vote.personId) ?? 0)
		) {
			continue
		}
		found.push({
			person: {id: vote.personId, name: named.find((person) => person.id === vote.personId)!.name!},
			candidate: {...candidate, faces: clearest(accountId, candidate.id, SUGGESTION_FACES)},
			share: vote.faces / vote.voters,
		})
	}
	return found.sort((first, second) => second.share - first.share).map(({share, ...suggestion}) => suggestion)
}

// Who the clearest faces of someone unnamed voted for: the named person the
// most of them would have joined, with how many of the `voters` did, in how
// many pictures, how many chose the next most chosen, and how many pictures
// the two are in together
type Vote = {personId: string; faces: number; items: number; voters: number; nextFaces: number; together: number}

// The votes last counted on a connection for each account, and what they were
// counted from. Counting compares every voter with every named person's
// average face, which is seconds where many people are named, and it comes
// out the same until a face is placed, or someone is named, merged or
// corrected. They are counted again more often than that: whenever either
// file has been written to at all, which the library changing does as well
// (its sync is noted in umbrel.db). Never less often.
const counted = new WeakMap<Database, Map<string, {from: string; votes: Map<string, Vote>}>>()

// The vote of each of the `unnamed`, where any of their faces voted, among
// the `named`: both in the order they are listed
function votesOf(database: Database, accountId: string, named: string[], unnamed: string[]) {
	// Neither file has been written to since they were counted, by anyone else
	// or from here, and they would be counted for the same people
	const from = [
		database.pragma('umbrel.data_version', {simple: true}),
		database.pragma('embeddings.data_version', {simple: true}),
		database.prepare('SELECT total_changes()').pluck().get(),
		...named,
		'',
		...unnamed,
	].join(' ')
	const accounts = counted.get(database) ?? new Map<string, {from: string; votes: Map<string, Vote>}>()
	counted.set(database, accounts)
	const last = accounts.get(accountId)
	if (last?.from === from) return last.votes

	// Each named person's faces summed, and how long the sum is: the same
	// for every face compared with it
	const averaged = averages(database, accountId, true)
	const people = named.flatMap((id) => {
		const sum = averaged.get(id)?.sum
		return sum ? [{id, sum, length: Math.sqrt(dot(sum, sum))}] : []
	})
	// How many pictures each named person is in with each other person: in
	// the same photo, or the same frame of a video
	const together = new Map(
		(
			database
				.prepare(
					`SELECT first.person_id || ' ' || second.person_id AS pair, COUNT(DISTINCT first.content_hash) AS items
					FROM umbrel.photos_people AS person
					JOIN umbrel.photos_faces AS first ON first.person_id = person.id
					JOIN umbrel.photos_faces AS second ON second.account_id = first.account_id
						AND second.content_hash = first.content_hash AND second.person_id != first.person_id
					-- Only that the content's faces are still there is asked, which their index
					-- answers, and of one of the two: a content's faces come and go together
					JOIN embeddings.faces AS still ON still.hash = first.content_hash AND still.face = first.face
					WHERE person.account_id = ? AND person.name IS NOT NULL AND first.at_ms IS second.at_ms
						AND first.clarity IS NOT NULL AND second.clarity IS NOT NULL
					GROUP BY first.person_id, second.person_id`,
				)
				.all(accountId) as Array<{pair: string; items: number}>
		).map(({pair, items}) => [pair, items]),
	)
	// From the clearest, and no further than the voters (see clearestFaces)
	const facesOf = database.prepare(
		`SELECT assigned.content_hash AS hash, face.embedding FROM umbrel.photos_faces AS assigned
		CROSS JOIN embeddings.faces AS face ON face.hash = assigned.content_hash AND face.face = assigned.face
		WHERE assigned.account_id = ? AND assigned.person_id = ? AND assigned.clarity IS NOT NULL
		ORDER BY assigned.clarity DESC LIMIT ${SUGGESTION_VOTERS}`,
	)
	const votes = new Map<string, Vote>()
	for (const candidateId of unnamed) {
		const chosen = new Map<string, {faces: number; items: Set<string>}>()
		const faces = facesOf.all(accountId, candidateId) as Array<{hash: Buffer; embedding: Buffer}>
		for (const {hash, embedding} of faces) {
			const face = faceEmbedding(embedding)
			let best: {id: string; likeness: number} | undefined
			for (const {id, sum, length} of people) {
				const likeness = dot(face, sum) / length || 0
				if (likeness >= SAME_PERSON && likeness > (best?.likeness ?? 0)) best = {id, likeness}
			}
			if (!best) continue
			const choice = chosen.get(best.id) ?? {faces: 0, items: new Set()}
			chosen.set(best.id, choice)
			choice.faces++
			choice.items.add(hash.toString('hex'))
		}
		const [first, second] = [...chosen].sort(([, a], [, b]) => b.faces - a.faces)
		if (!first) continue
		const [personId, choice] = first
		votes.set(candidateId, {
			personId,
			faces: choice.faces,
			items: choice.items.size,
			voters: faces.length,
			nextFaces: second?.[1].faces ?? 0,
			together: together.get(`${personId} ${candidateId}`) ?? 0,
		})
	}
	accounts.set(accountId, {from, votes})
	return votes
}

// The user's changes. Each resolves to whether there was anything to change.

export function renamePerson(database: Database, accountId: string, id: string, name: string) {
	return (
		database
			.prepare('UPDATE umbrel.photos_people SET name = ? WHERE id = ? AND account_id = ?')
			.run(name || null, id, accountId).changes > 0
	)
}

export function setPersonHidden(database: Database, accountId: string, id: string, hidden: boolean) {
	return (
		database
			.prepare('UPDATE umbrel.photos_people SET is_hidden = ? WHERE id = ? AND account_id = ?')
			.run(Number(hidden), id, accountId).changes > 0
	)
}

// What these people are in, each once: in the account's library or its Trash,
// or only what is in the library and `hidden` (1) or not (0)
export function contentsOfPeople(database: Database, accountId: string, ids: string[], hidden?: number) {
	return database
		.prepare(
			`SELECT DISTINCT item.content_hash FROM json_each(?) AS wanted
			CROSS JOIN umbrel.photos_people AS person ON person.id = wanted.value
			CROSS JOIN umbrel.photos_faces AS assigned ON assigned.person_id = person.id
			CROSS JOIN photos_library_items AS item ON item.account_id = person.account_id
				AND item.content_hash = assigned.content_hash
				${hidden === undefined ? '' : `AND item.root_kind = 'home' AND item.is_hidden = ${hidden}`}
			WHERE person.account_id = ?`,
		)
		.pluck()
		.all(JSON.stringify(ids), accountId) as Buffer[]
}

// Which of these contents someone else is in whose photos stay hidden
export function keptHidden(database: Database, accountId: string, hashes: Buffer[], except: string[]) {
	const kept = database
		.prepare(
			`SELECT EXISTS (SELECT 1 FROM umbrel.photos_faces AS assigned
				JOIN umbrel.photos_people AS person ON person.id = assigned.person_id
				WHERE assigned.account_id = ? AND assigned.content_hash = ? AND person.hides_photos = 1
					AND person.id NOT IN (SELECT value FROM json_each(?)))`,
		)
		.pluck()
	const exceptIds = JSON.stringify(except)
	return new Set(hashes.filter((hash) => kept.get(accountId, hash, exceptIds)).map((hash) => hash.toString('hex')))
}

export function setPeopleHidePhotos(database: Database, accountId: string, ids: string[], hides: boolean) {
	return database
		.prepare(
			`UPDATE umbrel.photos_people SET hides_photos = ?
			WHERE account_id = ? AND id IN (SELECT value FROM json_each(?)) AND hides_photos IS NOT ?`,
		)
		.run(Number(hides), accountId, JSON.stringify(ids), Number(hides)).changes
}

// Someone whose photos were hidden and who has been brought back by hand,
// photo by photo, until there is nothing of them in Hidden: they are no longer
// hidden there. `hashes` are what was brought back last.
export function stopHidingPhotos(database: Database, accountId: string, hashes: Buffer[]) {
	const hiding = database
		.prepare('SELECT id FROM umbrel.photos_people WHERE account_id = ? AND hides_photos = 1')
		.pluck()
		.all(accountId) as string[]
	if (hiding.length === 0) return
	const isIn = database
		.prepare('SELECT 1 FROM umbrel.photos_faces WHERE account_id = ? AND content_hash = ? AND person_id = ?')
		.pluck()
	const inHidden = database
		.prepare(
			`SELECT EXISTS (SELECT 1 FROM umbrel.photos_faces AS assigned
				CROSS JOIN photos_library_items AS item ON item.account_id = assigned.account_id
					AND item.content_hash = assigned.content_hash AND item.root_kind = 'home' AND item.is_hidden = 1
				WHERE assigned.account_id = ? AND assigned.person_id = ?)`,
		)
		.pluck()
	const done = hiding.filter(
		(id) => hashes.some((hash) => isIn.get(accountId, hash, id)) && !inHidden.get(accountId, id),
	)
	if (done.length > 0) setPeopleHidePhotos(database, accountId, done, false)
}

// Without a content, the cover goes back to the clearest face
export function setPersonCover(database: Database, accountId: string, id: string, hash?: Buffer) {
	return (
		database
			.prepare('UPDATE umbrel.photos_people SET cover_content_hash = ? WHERE id = ? AND account_id = ?')
			.run(hash ?? null, id, accountId).changes > 0
	)
}

// Folds `ids` into `into`: one person afterwards, who keeps `into`'s name, and
// whose photos are hidden if `into`'s were
export function mergePeople(database: Database, accountId: string, into: string, ids: string[]) {
	const owned = database.prepare('SELECT 1 FROM umbrel.photos_people WHERE id = ? AND account_id = ?')
	const others = ids.filter((id) => id !== into)
	if (!owned.get(into, accountId) || others.some((id) => !owned.get(id, accountId))) return false
	for (const id of others) {
		database.prepare('UPDATE umbrel.photos_faces SET person_id = ? WHERE person_id = ?').run(into, id)
		database.prepare('DELETE FROM umbrel.photos_people WHERE id = ?').run(id)
	}
	return true
}

// "This isn't them": takes the person off these contents for good. Their
// faces there belong to nobody, and stay that way.
export function removePersonContents(database: Database, accountId: string, id: string, hashes: Buffer[]) {
	const remove = database.prepare(
		'UPDATE umbrel.photos_faces SET person_id = NULL WHERE account_id = ? AND person_id = ? AND content_hash = ?',
	)
	let removed = 0
	for (const hash of hashes) removed += remove.run(accountId, id, hash).changes
	return removed
}

// "No, that isn't them": `candidateId` is never suggested as `id` again
export function dismissSuggestion(database: Database, accountId: string, id: string, candidateId: string) {
	const owned = database.prepare('SELECT 1 FROM umbrel.photos_people WHERE id = ? AND account_id = ?')
	if (!owned.get(id, accountId) || !owned.get(candidateId, accountId)) return false
	database
		.prepare('INSERT OR IGNORE INTO umbrel.photos_people_dismissed(person_id, candidate_id) VALUES (?, ?)')
		.run(id, candidateId)
	return true
}
