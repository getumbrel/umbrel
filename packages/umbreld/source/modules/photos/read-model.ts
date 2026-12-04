import type DatabaseTypes from 'better-sqlite3'

import {photoLibraryCte as rawPhotoLibraryCte} from './library-sql.ts'

type Database = DatabaseTypes.Database
const BATCH_SIZE = 128
const sets = [
	['locations', 'authorized_locations'],
	['pairs', 'derived_live_pairs'],
	['active_pairs', 'active_live_pairs'],
	['items', 'logical_items'],
] as const

// These CTEs provide account-scoped names for existing query expressions. They
// are ordinary indexed tables: no authorization, ranking or pairing runs here.
// `access` pins how logical_items reads its table where the planner, which has
// no statistics to go on, would otherwise choose badly.
export function photoLibraryCte(
	count = 0,
	details = false,
	access: '' | 'INDEXED BY photos_library_items_key' | 'NOT INDEXED' = '',
) {
	return `WITH ${
		count
			? `requested_values(content_hash) AS (VALUES ${Array.from({length: count}, () => '(?)').join(',')}),
	requested_hashes AS (SELECT DISTINCT content_hash FROM requested_values WHERE content_hash IS NOT NULL),`
			: ''
	}
	requested_account(account_id) AS (VALUES (?)),
	authorized_locations AS (SELECT * FROM photos_library_locations WHERE account_id = (SELECT account_id FROM requested_account)),
	derived_live_pairs AS (SELECT * FROM photos_library_pairs WHERE account_id = (SELECT account_id FROM requested_account)),
	active_live_pairs AS (SELECT * FROM photos_library_active_pairs WHERE account_id = (SELECT account_id FROM requested_account)),
	logical_items AS (SELECT item.* ${
		details
			? `, metadata.camera_make, metadata.camera_model, metadata.lens,
		metadata.focal_length, metadata.aperture, metadata.exposure, metadata.iso,
		metadata.latitude, metadata.longitude, metadata.altitude, metadata.user_comment`
			: ''
	}
		FROM photos_library_items AS item ${access}
		${details ? 'LEFT JOIN media_metadata AS metadata ON metadata.content_id = item.content_id' : ''}
		WHERE item.account_id = (SELECT account_id FROM requested_account))`
}

export default class PhotosReadModel {
	#statements = new WeakMap<Database, Map<string, DatabaseTypes.Statement>>()

	#prepare(database: Database, sql: string) {
		let statements = this.#statements.get(database)
		if (!statements) this.#statements.set(database, (statements = new Map()))
		let statement = statements.get(sql)
		if (!statement) statements.set(sql, (statement = database.prepare(sql)))
		return statement
	}

	// Old selected pairs remain available after metadata/path changes. Walk them
	// together with the current exact-ID/fallback graph until it stops growing.
	// This also preserves peers of a deleted content row, whose hash can no
	// longer be resolved through contents.
	dependencies(database: Database, accountId: string, hashes: Buffer[]) {
		const known = new Map(hashes.map((hash) => [hash.toString('hex'), hash]))
		let pending = [...known.values()]
		const expanded = new Set<string>()
		while (pending.length) {
			const batch = pending.splice(0, BATCH_SIZE)
			let capacity = 1
			while (capacity < batch.length) capacity *= 2
			const parameters = [...batch, ...Array<null>(capacity - batch.length).fill(null), accountId]
			const rows = this.#prepare(
				database,
				`${rawPhotoLibraryCte(capacity)}
				SELECT content_hash, 1 AS expanded FROM relevant_contents
				UNION SELECT motion_hash, 0 FROM photos_library_pairs
				WHERE account_id = (SELECT account_id FROM requested_account)
					AND still_hash IN (SELECT content_hash FROM relevant_contents)
				UNION SELECT still_hash, 0 FROM photos_library_pairs
				WHERE account_id = (SELECT account_id FROM requested_account)
					AND motion_hash IN (SELECT content_hash FROM relevant_contents)`,
			).all(...parameters) as Array<{content_hash: Buffer; expanded: number}>
			// The recursive query already expanded every raw peer and examined
			// their old pair edges. Revisit only peers reached solely by old edges.
			for (const row of rows) if (row.expanded) expanded.add(row.content_hash.toString('hex'))
			for (const {content_hash: hash} of rows) {
				if (known.has(hash.toString('hex'))) continue
				known.set(hash.toString('hex'), hash)
				if (!expanded.has(hash.toString('hex'))) pending.push(hash)
			}
			pending = pending.filter((hash) => !expanded.has(hash.toString('hex')))
		}
		return [...known.values()]
	}

	// trace, when given, is called after each statement of the rebuild
	refresh(database: Database, accountId: string, hashes?: Buffer[], trace?: (message: string) => void) {
		let stepStartedAt = performance.now()
		const step = (message: string) => {
			if (!trace) return
			trace(`Photos library rebuild: ${message} in ${Math.round(performance.now() - stepStartedAt)}ms`)
			stepStartedAt = performance.now()
		}
		// Call inside the same transaction as the indexed/durable mutation. TEMP
		// staging bounds intermediate work without storing a second EXIF copy.
		if (!database.prepare("SELECT 1 FROM sqlite_temp_schema WHERE name = 'photos_stage_hashes'").get()) {
			for (const [name, cte] of sets) {
				database
					.prepare(
						`CREATE TEMP TABLE photos_stage_${name} AS
					${rawPhotoLibraryCte()} SELECT * FROM ${cte} WHERE 0`,
					)
					.run(accountId)
			}
			database.exec(`
				CREATE TEMP TABLE photos_stage_hashes(content_hash BLOB PRIMARY KEY);
				-- Later stages look up earlier ones per row. Without these, a full
				-- rebuild checks every Live Photo pair against every staged location.
				CREATE INDEX temp.photos_stage_locations_by_content
					ON photos_stage_locations(account_id, content_hash, root_kind);
				CREATE INDEX temp.photos_stage_pairs_by_still ON photos_stage_pairs(account_id, still_hash);
				CREATE INDEX temp.photos_stage_active_pairs_by_still
					ON photos_stage_active_pairs(account_id, still_hash, root_kind);
				CREATE INDEX temp.photos_stage_active_pairs_by_motion
					ON photos_stage_active_pairs(account_id, motion_hash, root_kind);
			`)
		}
		const affected = hashes ? this.dependencies(database, accountId, hashes) : undefined
		if (affected?.length === 0) return
		// Expand the whole component before replacing pairs; batches must not
		// lose the pre-change dependencies needed by a subsequent batch.
		const remaining = affected ? new Map(affected.map((hash) => [hash.toString('hex'), hash])) : undefined
		do {
			const batch = remaining ? [...remaining.values()].slice(0, BATCH_SIZE) : undefined
			const stages: string[] = []
			let capacity = 0
			if (batch) {
				capacity = 1
				while (capacity < batch.length) capacity *= 2
			}
			const parameters = [...(batch ?? []), ...Array<null>(capacity - (batch?.length ?? 0)).fill(null), accountId]
			for (const [name, cte] of sets) {
				database.exec(`DELETE FROM temp.photos_stage_${name}`)
				const {changes} = this.#prepare(
					database,
					`INSERT INTO temp.photos_stage_${name}
					${rawPhotoLibraryCte(capacity, stages)} SELECT * FROM ${cte}`,
				).run(...parameters)
				stages.push(name)
				step(`staged ${changes} ${name}`)
			}
			database.exec('DELETE FROM temp.photos_stage_hashes')
			if (batch) {
				const insert = this.#prepare(database, 'INSERT OR IGNORE INTO temp.photos_stage_hashes VALUES (?)')
				// The raw projection may include peers outside this batch. Replace
				// that complete result together, including invisible motion rows.
				const rows = this.#prepare(
					database,
					`${rawPhotoLibraryCte(capacity)} SELECT content_hash FROM relevant_contents`,
				).all(...parameters) as Array<{content_hash: Buffer}>
				for (const {content_hash} of rows) {
					insert.run(content_hash)
					// A batch can project a much larger Live Photo component. Do not
					// recompute that component once for every remaining seed batch.
					remaining!.delete(content_hash.toString('hex'))
				}
			}
			for (const [name] of sets) {
				const key = name === 'pairs' || name === 'active_pairs' ? 'still_hash' : 'content_hash'
				// What others share with the account stays (see refreshShared),
				// but for what it now has a copy of its own of, which takes its place
				const shared = name === 'items' || name === 'locations'
				// A few contents of an account are found by its key. Left to choose,
				// SQLite reads every row of the account from an index that holds
				// whose each row is, which the key does not.
				const access = shared && batch ? `INDEXED BY photos_library_${name}_key` : ''
				this.#prepare(
					database,
					`DELETE FROM photos_library_${name} ${access} WHERE account_id = ?
					${batch ? `AND ${key} IN (SELECT content_hash FROM temp.photos_stage_hashes)` : ''}
					${
						shared
							? `AND (shared_owner_id IS NULL OR content_hash IN (
								SELECT content_hash FROM temp.photos_stage_items WHERE root_kind = 'home'))`
							: ''
					}`,
				).run(accountId)
				const columns = (database.prepare(`PRAGMA table_info(photos_library_${name})`).all() as Array<{name: string}>)
					.map(({name}) => name)
					.join(',')
				this.#prepare(
					database,
					`INSERT INTO photos_library_${name}(${columns}) SELECT ${columns} FROM temp.photos_stage_${name}`,
				).run()
				step(`replaced ${name}`)
			}
			this.#prepare(
				database,
				`UPDATE umbrel.photos_content_state AS state SET effective_taken_at = (
				SELECT logical_taken_at FROM photos_library_items
				WHERE account_id = state.account_id AND content_hash = state.content_hash AND root_kind = 'home')
				WHERE account_id = ? ${batch ? 'AND content_hash IN (SELECT content_hash FROM temp.photos_stage_hashes)' : ''}`,
			).run(accountId)
			step('updated timeline dates')
			for (const schema of ['main', 'umbrel']) {
				this.#prepare(
					database,
					`DELETE FROM ${schema}.photos_read_model_dirty_contents WHERE account_id = ?
					${batch ? 'AND content_hash IN (SELECT content_hash FROM temp.photos_stage_hashes)' : ''}`,
				).run(accountId)
				if (!batch)
					this.#prepare(database, `DELETE FROM ${schema}.photos_read_model_dirty_accounts WHERE account_id = ?`).run(
						accountId,
					)
			}
			// What others see of these is worked out again from the rows just written
			if (this.#sharing(database)) {
				this.#prepare(
					database,
					`INSERT OR IGNORE INTO main.photos_read_model_dirty_shares
					${batch ? 'SELECT content_hash FROM temp.photos_stage_hashes' : `VALUES (x'')`}`,
				).run()
			}
		} while (remaining?.size)
	}

	// Journals contents whose shared rows are to be worked out again: what an
	// account hid, or brought back, is no longer or once more what it shares
	journalShares(database: Database, hashes: Buffer[]) {
		if (hashes.length === 0 || !this.#sharing(database)) return
		const journal = this.#prepare(database, 'INSERT OR IGNORE INTO main.photos_read_model_dirty_shares VALUES (?)')
		for (const hash of hashes) journal.run(hash)
	}

	// Whether any account shares anything with another
	#sharing(database: Database) {
		return Boolean(
			this.#prepare(
				database,
				`SELECT EXISTS (SELECT 1 FROM umbrel.photos_library_shares)
					OR EXISTS (SELECT 1 FROM umbrel.photos_album_members)`,
			)
				.pluck()
				.get(),
		)
	}

	// What accounts share with each other, written as rows of the libraries of
	// the ones they share it with, so that every view of a library, and People,
	// reads them as it reads the account's own. A row is a copy of its owner's
	// row: whose photo it is (shared_owner_id), who passed it on as its source
	// (`account:<id>`), the reader's own favourite, and nothing of where its
	// owner keeps it.
	//
	// Who can see a photo is worked out from its owner outwards, so that it can
	// be seen only while a chain of shares leads back to someone who has it:
	//  - a library is shared with the accounts its owner chose, which see what
	//    is the owner's own and nothing that was shared with the owner
	//  - a photo in an album shared with others is seen by everyone in the
	//    album, while whoever added it can see it themselves. That may be
	//    someone it was shared with, who thereby passes it on.
	// What an account hides it shares with nobody, its own or passed on: it is
	// as if it were not in its library, until it is brought back. What is
	// shared with an account it hides for itself alone, as it favourites it.
	// A photo an account has a copy of its own of is shown as its own. Of
	// several ways to one, the one straight from an owner is kept.
	//
	// Works out again the contents journaled as changed (or all of them), and
	// resolves to the accounts whose libraries that touched. The accounts and
	// contents that are no longer shared are left in temp.photos_shared_lost.
	refreshShared(database: Database, everything = false): string[] {
		const dirty = `SELECT content_hash FROM main.photos_read_model_dirty_shares
			UNION SELECT content_hash FROM umbrel.photos_read_model_dirty_shares`
		everything ||= Boolean(this.#prepare(database, `SELECT 1 FROM (${dirty}) WHERE length(content_hash) = 0`).get())
		if (!database.prepare("SELECT 1 FROM sqlite_temp_schema WHERE name = 'photos_shared_hashes'").get()) {
			database.exec(`
				CREATE TEMP TABLE photos_shared_hashes(content_hash BLOB PRIMARY KEY) WITHOUT ROWID;
				CREATE TEMP TABLE photos_shared_participants(
					album_id TEXT, account_id TEXT, PRIMARY KEY(album_id, account_id)
				) WITHOUT ROWID;
				CREATE TEMP TABLE photos_shared_visible(
					account_id TEXT, content_hash BLOB, owner_id TEXT, via_id TEXT, PRIMARY KEY(account_id, content_hash)
				) WITHOUT ROWID;
				CREATE TEMP TABLE photos_shared_lost(
					account_id TEXT, content_hash BLOB, PRIMARY KEY(account_id, content_hash)
				) WITHOUT ROWID;
				-- The shared rows as they should be, to be set beside the ones there are
				CREATE TEMP TABLE photos_shared_staged_items AS SELECT * FROM photos_library_items LIMIT 0;
				CREATE TEMP TABLE photos_shared_staged_locations AS SELECT * FROM photos_library_locations LIMIT 0;
				CREATE UNIQUE INDEX temp.photos_shared_staged_items_key
					ON photos_shared_staged_items(account_id, content_hash);
				CREATE UNIQUE INDEX temp.photos_shared_staged_locations_key
					ON photos_shared_staged_locations(account_id, content_hash);
			`)
		}
		for (const table of ['hashes', 'participants', 'visible', 'lost']) {
			database.exec(`DELETE FROM temp.photos_shared_${table}`)
		}
		if (!everything) {
			const {changes} = this.#prepare(database, `INSERT INTO temp.photos_shared_hashes ${dirty}`).run()
			if (changes === 0) return []
		}
		// Everyone in each album that is shared: whoever it is shared with, and its owner
		this.#prepare(
			database,
			`INSERT INTO temp.photos_shared_participants
			SELECT album_id, account_id FROM umbrel.photos_album_members
			UNION SELECT id, account_id FROM umbrel.photos_albums
			WHERE id IN (SELECT album_id FROM umbrel.photos_album_members)`,
		).run()
		const target = everything ? '' : 'temp.photos_shared_hashes AS target CROSS JOIN'
		// An account's own row for a content
		const ownRow = 'photos_library_items AS own INDEXED BY photos_library_items_key'
		const isOwn = (account: string, hash: string) =>
			`own.account_id = ${account} AND own.content_hash = ${hash} AND own.root_kind = 'home'
				AND own.shared_owner_id IS NULL`
		// ... which it shares while it does not hide it
		const shares = (account: string, hash: string) => `${isOwn(account, hash)} AND own.is_hidden = 0`
		// Whoever added something to an album, and everyone else in it
		const album = (account: string) =>
			`CROSS JOIN temp.photos_shared_participants AS adder
				ON adder.album_id = added.album_id AND adder.account_id = ${account}
			CROSS JOIN temp.photos_shared_participants AS participant
				ON participant.album_id = added.album_id AND participant.account_id <> ${account}`
		this.#prepare(
			database,
			`INSERT INTO temp.photos_shared_visible(account_id, content_hash, owner_id, via_id)
			WITH RECURSIVE visible(content_hash, account_id, owner_id, via_id) AS (
				SELECT own.content_hash, share.account_id, share.owner_id, share.owner_id
				FROM ${target} umbrel.photos_library_shares AS share
				CROSS JOIN ${
					everything
						? `photos_library_items AS own INDEXED BY photos_library_items_summary
							ON own.account_id = share.owner_id AND own.root_kind = 'home' AND own.is_hidden = 0
							AND own.shared_owner_id IS NULL`
						: `${ownRow} ON ${shares('share.owner_id', 'target.content_hash')}`
				}

				UNION
				SELECT added.content_hash, participant.account_id, added.added_by, added.added_by
				FROM ${
					everything
						? `(SELECT DISTINCT album_id FROM temp.photos_shared_participants) AS shared
							CROSS JOIN umbrel.photos_album_items AS added ON added.album_id = shared.album_id`
						: `${target} umbrel.photos_album_items AS added INDEXED BY photos_album_items_by_content
							ON added.content_hash = target.content_hash`
				}
				${album('added.added_by')}
				CROSS JOIN ${ownRow} ON ${shares('added.added_by', 'added.content_hash')}

				UNION
				SELECT visible.content_hash, participant.account_id, visible.owner_id, visible.account_id
				FROM visible
				CROSS JOIN umbrel.photos_album_items AS added INDEXED BY photos_album_items_by_content
					ON added.content_hash = visible.content_hash AND added.added_by = visible.account_id
				${album('visible.account_id')}
				WHERE NOT EXISTS (
					SELECT 1 FROM umbrel.photos_content_state AS state
					WHERE state.account_id = visible.account_id AND state.content_hash = visible.content_hash
						AND state.is_hidden = 1
				)
			)
			SELECT account_id, content_hash, owner_id, via_id FROM (
				SELECT visible.*, ROW_NUMBER() OVER (
					PARTITION BY account_id, content_hash ORDER BY via_id = owner_id DESC, owner_id, via_id
				) AS choice
				FROM visible
				WHERE account_id IN (SELECT owner_id FROM index_roots WHERE kind = 'home')
					AND NOT EXISTS (
						SELECT 1 FROM ${ownRow} WHERE ${isOwn('visible.account_id', 'visible.content_hash')}
					)
			) WHERE choice = 1`,
		).run()
		const scope = everything ? '' : 'AND content_hash IN (SELECT content_hash FROM temp.photos_shared_hashes)'
		// Whoever these were shared with until now ...
		this.#prepare(
			database,
			`INSERT INTO temp.photos_shared_lost
			SELECT account_id, content_hash FROM photos_library_items INDEXED BY photos_library_items_shared
			WHERE shared_owner_id IS NOT NULL ${scope}`,
		).run()
		const accounts = this.#prepare(
			database,
			`SELECT account_id FROM temp.photos_shared_lost UNION SELECT account_id FROM temp.photos_shared_visible`,
		)
			.pluck()
			.all() as string[]
		// ... of whom the ones they no longer are lost them
		this.#prepare(
			database,
			`DELETE FROM temp.photos_shared_lost WHERE EXISTS (
				SELECT 1 FROM temp.photos_shared_visible AS visible
				WHERE visible.account_id = photos_shared_lost.account_id
					AND visible.content_hash = photos_shared_lost.content_hash)`,
		).run()
		const columns = (table: string) =>
			(database.prepare(`PRAGMA table_info(${table})`).all() as Array<{name: string}>).map(({name}) => name)
		const copied = `FROM temp.photos_shared_visible AS visible
			CROSS JOIN ${ownRow} ON ${isOwn('visible.owner_id', 'visible.content_hash')}
			LEFT JOIN umbrel.photos_content_state AS state
				ON state.account_id = visible.account_id AND state.content_hash = visible.content_hash`
		const theirs: Record<string, string> = {
			account_id: 'visible.account_id',
			shared_owner_id: 'visible.owner_id',
			source_id: `'account:' || visible.via_id`,
			source_type: `'account'`,
			is_favorite: 'COALESCE(state.is_favorite, 0)',
			is_hidden: 'COALESCE(state.is_hidden, 0)',
			// Where its owner keeps it, and what that says of the files beside it
			root_virtual_path: 'NULL',
			relative_path: 'NULL',
			live_fallback_parent: 'NULL',
			live_fallback_stem: 'NULL',
			live_identifier: 'NULL',
			search_text: '(SELECT search_text FROM media_metadata WHERE content_id = own.content_id)',
		}
		// The rows as they should be are set beside the ones there are, and only
		// what differs is written: a library shared with someone costs its rows
		// once, and working all of it out again when little or nothing changed
		// (a rebuild, a recovery) writes little or nothing.
		for (const name of ['items', 'locations']) {
			const table = `photos_library_${name}`
			const staged = `temp.photos_shared_staged_${name}`
			const names = columns(table)
			database.exec(`DELETE FROM ${staged}`)
			this.#prepare(
				database,
				`INSERT INTO ${staged}(${names.join(',')})
				SELECT ${names.map((column) => theirs[column] ?? `own.${column}`).join(',')} ${copied}`,
			).run()
			// One row for each account of each content: found by those, and the
			// same when nothing else of it differs either
			const key = ['account_id', 'content_hash']
			const found = (row: string) => key.map((column) => `staged.${column} = ${row}.${column}`).join(' AND ')
			const same = names
				.filter((column) => !key.includes(column))
				.map((column) => `staged.${column} IS ${table}.${column}`)
				.join(' AND ')
			this.#prepare(
				database,
				`DELETE FROM ${table} INDEXED BY ${table}_shared WHERE shared_owner_id IS NOT NULL ${scope}
				AND NOT EXISTS (SELECT 1 FROM ${staged} AS staged WHERE ${found(table)} AND ${same})`,
			).run()
			this.#prepare(
				database,
				`INSERT INTO ${table}(${names.join(',')}) SELECT ${names.join(',')} FROM ${staged} AS staged
				WHERE NOT EXISTS (
					SELECT 1 FROM ${table} AS kept INDEXED BY ${table}_shared
					WHERE ${found('kept')} AND kept.shared_owner_id IS NOT NULL
				)`,
			).run()
			database.exec(`DELETE FROM ${staged}`)
		}
		for (const schema of ['main', 'umbrel']) database.exec(`DELETE FROM ${schema}.photos_read_model_dirty_shares`)
		return accounts
	}

	removeAccount(database: Database, accountId: string) {
		this.#prepare(
			database,
			'UPDATE umbrel.photos_content_state SET effective_taken_at = NULL WHERE account_id = ?',
		).run(accountId)
		for (const [name] of sets)
			this.#prepare(database, `DELETE FROM photos_library_${name} WHERE account_id = ?`).run(accountId)
		// What it shared with others goes with it
		if (this.#sharing(database)) database.exec(`INSERT OR IGNORE INTO main.photos_read_model_dirty_shares VALUES (x'')`)
		for (const schema of ['main', 'umbrel']) {
			for (const kind of ['contents', 'accounts'])
				this.#prepare(database, `DELETE FROM ${schema}.photos_read_model_dirty_${kind} WHERE account_id = ?`).run(
					accountId,
				)
		}
	}
}
