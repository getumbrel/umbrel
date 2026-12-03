import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'

import {$} from 'execa'
import fetch from 'node-fetch'

import type Umbreld from '../../../index.ts'

export default async function appScript(
	umbreld: Umbreld,
	command: string,
	arg: string,
	inheritStdio: boolean = true,
	{
		maxOutputBytes,
		dataRoots = {[arg]: `${umbreld.dataDirectory}/app-data/${arg}/data`},
	}: {maxOutputBytes?: number; dataRoots?: Record<string, string>} = {},
) {
	// Prevent breaking test output
	if (process.env.TEST === 'true') inheritStdio = false

	const currentFilename = fileURLToPath(import.meta.url)
	const currentDirname = dirname(currentFilename)
	const scriptPath = join(currentDirname, 'app-script')
	// Allow repo to be unset, needed if the repo hasn't been pulled yet after a mmigration
	// or a 3rd party app had it's repo uninstalled.
	let SCRIPT_APP_REPO_DIR = ''
	try {
		SCRIPT_APP_REPO_DIR = await umbreld.appStore.getAppTemplateFilePath(arg)
	} catch {}
	const torEnabled = await umbreld.store.get('torEnabled')
	const androidTermux = process.env.UMBREL_ANDROID_TERMUX === '1'
	const dockerHost = process.env.UMBREL_DOCKER_HOST ?? 'tcp://127.0.0.1:2375'
	if (androidTermux && !['ls-installed', 'ls-dependencies', 'ls-transitive-dependencies', 'images'].includes(command)) {
		const dockerApiBase = dockerHost.startsWith('tcp://') ? `http://${dockerHost.slice(6)}` : dockerHost
		const normalizedDockerApiBase = dockerApiBase.endsWith('/') ? dockerApiBase.slice(0, -1) : dockerApiBase
		const pingUrl = `${normalizedDockerApiBase}/_ping`
		let response
		try {
			response = await fetch(pingUrl, {signal: AbortSignal.timeout(5000)})
		} catch (error) {
			throw new Error(`[vm-lab-docker-unavailable] Cannot reach Docker in VM Lab at ${dockerHost}: ${String(error)}`)
		}
		if (!response.ok || (await response.text()) !== 'OK') {
			throw new Error(`[vm-lab-docker-unavailable] Docker in VM Lab did not answer /_ping (HTTP ${response.status})`)
		}
	}
	const runScript = $({
		stdio: inheritStdio ? 'inherit' : 'pipe',
		env: {
			SCRIPT_UMBREL_ROOT: umbreld.dataDirectory,
			SCRIPT_DOCKER_FRAGMENTS: currentDirname,
			SCRIPT_APP_REPO_DIR,
			SCRIPT_APP_DATA_ROOTS: JSON.stringify(dataRoots),
			BITCOIN_NETWORK: 'mainnet', // Needed for legacy reasons otherwise the Bitcoin app fails to start
			TOR_PROXY_IP: '10.21.21.11',
			TOR_PROXY_PORT: '9050',
			TOR_PASSWORD: 'mLcLDdt5qqMxlq3wv8Din3UD44bTZHzRFhIktw38kWg=',
			TOR_HASHED_PASSWORD: '16:158FBE422B1A9D996073BE2B9EC38852C70CE12362CA016F8F6859C426',
			REMOTE_TOR_ACCESS: torEnabled ? 'true' : 'false',
			...(androidTermux
				? {
						UMBREL_ANDROID_TERMUX: '1',
						UMBREL_ENGINE_DATA_DIR: join(process.env.HOME ?? '', '.local/share/termux-engine'),
						DOCKER_HOST: dockerHost,
					}
				: {}),
		},
	})
	if (maxOutputBytes) return runScript`${scriptPath} ${command} ${arg} ${maxOutputBytes}`
	return runScript`${scriptPath} ${command} ${arg}`
}
