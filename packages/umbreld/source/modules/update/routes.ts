import {setTimeout} from 'node:timers/promises'
import {execFile} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import path from 'node:path'

import {TRPCError} from '@trpc/server'
import {z} from 'zod'

import {reboot} from '../system/system.ts'
import {isAndroidTermux} from '../../platforms/android-termux.ts'
import {setSystemStatus} from '../system/routes.ts'
import {privateProcedure, router} from '../server/trpc/trpc.ts'
import type {ProgressStatus} from '../apps/schema.ts'

// Checking or installing a release by URL, like a public test build, is root only, through
// `umbreld update <release url>`. Releases by URL can be any version, so a stolen browser session could
// otherwise roll a device back to an older signed release.
//
// Installing can be given the manifestHash of the release a check showed, so it only installs that one.
const releaseInput = z
	.object({
		releaseUrl: z.string().url().optional(),
		manifestHash: z
			.string()
			.regex(/^[0-9a-f]{64}$/)
			.optional(),
	})
	.optional()
const releaseProcedure = privateProcedure.input(releaseInput).use(({ctx, input, next}) => {
	if (input?.releaseUrl && ctx.principal?.actor !== 'system') {
		throw new TRPCError({code: 'FORBIDDEN', message: 'Only root can install a release by URL'})
	}
	return next()
})


const execFileAsync = promisify(execFile)
let mobileUpdateStatus: ProgressStatus = {running: false, progress: 0, description: '', error: false}

async function getMobileReleaseInfo() {
  const home = process.env.HOME || ''
  const repos = [
    {name: 'umbrel-on-android', path: process.env.UMBREL_ROOT || path.join(home, 'umbrel-on-android')},
    {name: 'moby-for-umbrel-on-android', path: process.env.MOBY_ROOT || path.join(home, 'moby-for-umbrel-on-android')},
  ]
  const [localHeads, remoteBranches] = await Promise.all([
    Promise.all(repos.map(async (repo) => {
      const result = await execFileAsync('git', ['rev-parse', 'HEAD'], {cwd: repo.path})
      return result.stdout.trim()
    })),
    Promise.all(repos.map(async (repo) => {
      const response = await fetch(`https://api.github.com/repos/brawlstarsarthurgg415-byte/${repo.name}/branches/android-termux`, {
        headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'Umbrel-Mobile-Updater'},
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw new Error(`GitHub respondeu HTTP ${response.status} ao consultar ${repo.name}`)
      return await response.json() as {commit: {sha: string; commit?: {message?: string}}}
    })),
  ])
  const umbrelSha = remoteBranches[0].commit.sha
  const mobySha = remoteBranches[1].commit.sha
  const manifestHash = createHash('sha256').update(`${umbrelSha}:${mobySha}`).digest('hex')
  const available = umbrelSha !== localHeads[0] || mobySha !== localHeads[1]
  const notes = [
    '## Atualização do Umbrel Mobile',
    '',
    `Umbrel: ${remoteBranches[0].commit.commit?.message?.split('\n')[0] || umbrelSha.slice(0, 7)}`,
    `Motor Android: ${remoteBranches[1].commit.commit?.message?.split('\n')[0] || mobySha.slice(0, 7)}`,
    '',
    'A atualização valida os commits, recompila o motor e tenta restaurar os commits anteriores se a validação falhar.',
  ].join('\n')
  return {available, name: `Umbrel Mobile ${umbrelSha.slice(0, 7)}`, releaseNotes: notes, manifestHash, umbrelSha, mobySha}
}

async function requestMobileUpdate(umbrelSha: string, mobySha: string) {
  const token = process.env.UMBREL_MOBILE_CONTROL_TOKEN
  if (!token) throw new TRPCError({code: 'PRECONDITION_FAILED', message: 'O gerenciador de serviços do Umbrel Mobile não está ativo.'})
  const response = await fetch('http://127.0.0.1:3020/update', {
    method: 'POST',
    headers: {'content-type': 'application/json', authorization: `Bearer ${token}`},
    body: JSON.stringify({umbrelSha, mobySha}),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new TRPCError({code: response.status === 409 ? 'CONFLICT' : 'PRECONDITION_FAILED', message: `Não foi possível iniciar a atualização (HTTP ${response.status}).`})
}

const procedures = {
	status: privateProcedure.query(async ({ctx}) => {
		if (!isAndroidTermux) return ctx.umbreld.update.getStatus()
		try {
			return JSON.parse(await readFile(path.join(process.env.HOME || '', '.local/state/umbrel-mobile/update-status.json'), 'utf8')) as ProgressStatus
		} catch {
			return mobileUpdateStatus
		}
	}),
	check: releaseProcedure.query(({ctx, input}) => {
		if (isAndroidTermux) return getMobileReleaseInfo()
		return ctx.umbreld.update.checkUpdate(input)
	}),
	// Always verifies the release. Skipping verification is only possible as root through
	// `umbreld update --skip-signature-check`, which never goes through the API.
	install: releaseProcedure.mutation(async ({ctx, input}) => {
		if (isAndroidTermux) {
			if (!input?.manifestHash) throw new TRPCError({code: 'BAD_REQUEST', message: 'Verifique a atualização antes de instalar.'})
			if (mobileUpdateStatus.running) throw new TRPCError({code: 'CONFLICT', message: 'Uma atualização já está em andamento.'})
			const release = await getMobileReleaseInfo()
			if (!release.available || release.manifestHash !== input.manifestHash) {
				throw new TRPCError({code: 'CONFLICT', message: 'A versão mudou desde a verificação. Verifique novamente.'})
			}
			await requestMobileUpdate(release.umbrelSha, release.mobySha)
			mobileUpdateStatus = {running: true, progress: 10, description: 'Preparando atualização do Umbrel Mobile...', error: false}
			setSystemStatus('updating')
			return true
		}
		if (ctx.umbreld.update.getStatus().running) {
			throw new TRPCError({code: 'CONFLICT', message: 'An update is already running'})
		}

		setSystemStatus('updating')
		let success = false
		try {
			success = await ctx.umbreld.update.install(input)
			if (success) {
				await setTimeout(1000)
				await ctx.umbreld.stop()
				await reboot()
			}
		} finally {
			if (!success) setSystemStatus('running')
		}
		return success
	}),
	getReleaseChannel: privateProcedure.query(({ctx}) => ctx.umbreld.update.getReleaseChannel()),
	setReleaseChannel: privateProcedure
		.input(z.object({channel: z.enum(['stable', 'beta'])}))
		.mutation(({ctx, input}) => {
			if (isAndroidTermux) {
				throw new TRPCError({
					code: 'PRECONDITION_FAILED',
					message: 'O canal de atualização do UmbrelOS não se aplica ao Umbrel Mobile.',
				})
			}
			return ctx.umbreld.update.setReleaseChannel(input.channel)
		}),
}

export default router(procedures)

// Older clients update through these, under the system router
export const legacySystemRoutes = router({
	updateStatus: procedures.status,
	checkUpdate: procedures.check,
	update: procedures.install,
	getReleaseChannel: procedures.getReleaseChannel,
	setReleaseChannel: procedures.setReleaseChannel,
})
