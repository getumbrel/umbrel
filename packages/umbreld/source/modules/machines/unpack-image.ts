import fsp from 'node:fs/promises'

import fse from 'fs-extra'

import {GiB, sandboxed} from '../utilities/sandbox.ts'
import {installCommandOptions} from './install-command.ts'

// Unpacks an xz-compressed catalog image and answers with the size of what was
// inside. xz is handed the two files already open and can reach nothing else.
//
// xz starts a thread for every core, each holding memory of its own, so what
// it uses grows with the machine. It is told how much to fit within and starts
// fewer threads to do so, down to one, which needs very little. The sandbox's
// own limit sits well above that, for whatever goes past it all the same.
export async function unpackXzImage(source: string, destination: string, signal: AbortSignal) {
	const input = await fsp.open(source, 'r')
	try {
		const output = await fsp.open(destination, 'w', 0o600)
		try {
			await sandboxed(
				'xz',
				['--decompress', '--stdout', '--memlimit-mt-decompress=256MiB'],
				{network: false, gpu: false, readablePaths: [], writablePaths: [], memoryLimit: GiB},
				{...installCommandOptions(signal), stdio: [input.fd, output.fd, 'pipe']},
			)
			return (await output.stat()).size
		} catch (error) {
			await fse.remove(destination)
			throw error
		} finally {
			await output.close()
		}
	} finally {
		await input.close()
	}
}
