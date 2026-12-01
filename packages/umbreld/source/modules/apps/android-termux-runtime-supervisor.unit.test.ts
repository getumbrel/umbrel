import {afterEach, describe, expect, it} from 'vitest'
import {chmod, mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises'
import os from 'node:os'
import nodePath from 'node:path'

import AndroidTermuxRuntimeSupervisor from './android-termux-runtime-supervisor.ts'
import {AppRuntimeComponentSchema} from './runtime-components.ts'

describe('AndroidTermuxRuntimeSupervisor', () => {
	let temporaryDirectory: string | undefined
	let supervisor: AndroidTermuxRuntimeSupervisor | undefined

	afterEach(async () => {
		if (supervisor) await supervisor.stopApp('test-app')
		if (temporaryDirectory) await rm(temporaryDirectory, {recursive: true, force: true})
		supervisor = undefined
		temporaryDirectory = undefined
	})

	it('starts and stops a native Termux component as a supervised process', async () => {
		temporaryDirectory = await mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-runtime-'))
		const appDirectory = nodePath.join(temporaryDirectory, 'app')
		const dataDirectory = nodePath.join(temporaryDirectory, 'app-data')
		await mkdir(appDirectory)
		const entrypoint = nodePath.join(appDirectory, 'worker.mjs')
		await writeFile(entrypoint, '#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n')
		await chmod(entrypoint, 0o755)

		supervisor = new AndroidTermuxRuntimeSupervisor()
		const component = AppRuntimeComponentSchema.parse({
			id: 'worker',
			runtime: 'native-termux',
			entrypoint: './worker.mjs',
		})
		const started = await supervisor.start({
			appId: 'test-app',
			appDirectory,
			dataDirectory,
			component,
		})
		expect(started.state).toBe('running')
		expect(started.pid).toBeTypeOf('number')

		const stopped = await supervisor.stop('test-app', 'worker', 1000)
		expect(stopped.state).toBe('stopped')
		expect(supervisor.list('test-app')).toHaveLength(0)
	})

	it('rejects a native entrypoint that escapes the app directory', async () => {
		temporaryDirectory = await mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-runtime-'))
		const appDirectory = nodePath.join(temporaryDirectory, 'app')
		const dataDirectory = nodePath.join(temporaryDirectory, 'app-data')
		await mkdir(appDirectory)
		const outsideEntrypoint = nodePath.join(temporaryDirectory, 'outside.sh')
		await writeFile(outsideEntrypoint, '#!/bin/sh\nexit 0\n')
		await chmod(outsideEntrypoint, 0o755)
		await symlink(outsideEntrypoint, nodePath.join(appDirectory, 'escape'))

		supervisor = new AndroidTermuxRuntimeSupervisor()
		const component = AppRuntimeComponentSchema.parse({
			id: 'escape',
			runtime: 'native-termux',
			entrypoint: './escape',
		})
		await expect(supervisor.start({appId: 'test-app', appDirectory, dataDirectory, component})).rejects.toThrow(
			'Native entrypoint must be a relative path beginning with ./',
		)
	})
})
