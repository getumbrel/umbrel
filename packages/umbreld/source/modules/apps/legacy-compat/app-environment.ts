import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'

import {$} from 'execa'

import {isAndroidTermux} from '../../../platforms/android-termux.ts'

import type Umbreld from '../../../index.ts'

export default async function appEnvironment(umbreld: Umbreld, command: string) {
	let inheritStdio = true
	// Prevent breaking test output
	if (process.env.TEST === 'true' || command === 'images') inheritStdio = false

	const currentFilename = fileURLToPath(import.meta.url)
	const currentDirname = dirname(currentFilename)
	const composePath = join(currentDirname, 'docker-compose.yml')
	const torEnabled = await umbreld.store.get('torEnabled')
	const engineDataDirectory = join(process.env.HOME ?? '', '.local/share/termux-engine')
	const composeCommand = isAndroidTermux ? 'termux-compose' : 'docker'
	const composeArgs = isAndroidTermux ? ['--data', engineDataDirectory] : []
	const options = {
		stdio: inheritStdio ? 'inherit' : 'pipe',
		cwd: umbreld.dataDirectory,
		env: {
			UMBREL_DATA_DIR: umbreld.dataDirectory,
			// TODO: Load these from somewhere more appropriate
			// GATEWAY_IP is also baked into the MCP connect UI
			// (INSTALLED_AGENT_MCP_URL in ui/src/routes/settings/mcp/agents.ts) —
			// keep them in sync if this ever changes
			NETWORK_IP: '10.21.0.0',
			GATEWAY_IP: '10.21.0.1',
			TOR_PROXY_IP: '10.21.21.11',
			TOR_PROXY_PORT: '9050',
			TOR_PASSWORD: 'mLcLDdt5qqMxlq3wv8Din3UD44bTZHzRFhIktw38kWg=',
			TOR_HASHED_PASSWORD: '16:158FBE422B1A9D996073BE2B9EC38852C70CE12362CA016F8F6859C426',
			UMBREL_LEGACY_COMPAT_DIR: currentDirname,
			UMBREL_TORRC: torEnabled ? `${currentDirname}/tor-server-torrc` : `${currentDirname}/tor-proxy-torrc`,
		},
	}
	if (command === 'up') {
		await $(
			options as any,
		)`${composeCommand} ${composeArgs} --project-name umbrel --file ${composePath} ${command} --build --detach --remove-orphans`
	} else if (command === 'images') {
		const {stdout} = await $(
			options as any,
		)`${composeCommand} ${composeArgs} --project-name umbrel --file ${composePath} --profile * config --images`
		return stdout.split('\n').filter(Boolean)
	} else {
		await $(options as any)`${composeCommand} ${composeArgs} --project-name umbrel --file ${composePath} ${command}`
	}
}
