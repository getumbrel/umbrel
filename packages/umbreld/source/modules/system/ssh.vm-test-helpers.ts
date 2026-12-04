import net from 'node:net'

import pRetry from 'p-retry'
import {Client as SshClient, type AnyAuthMethod} from 'ssh2'

import type {createTestVm} from '../test-utilities/create-test-umbreld.ts'

type TestVm = Awaited<ReturnType<typeof createTestVm>>

// A way to log in over SSH: the account's password, or a private key
export type Login = {password: string} | {key: string}

// Whether anything answers as an SSH server on the VM's SSH port. QEMU itself
// accepts the connection either way and closes it when nothing in the VM is
// listening.
export function sshIsListening(umbreld: TestVm) {
	return new Promise<boolean>((resolve) => {
		const socket = net.connect({host: '127.0.0.1', port: umbreld.vm.sshPort})
		const finish = (listening: boolean) => {
			socket.destroy()
			resolve(listening)
		}
		socket.setTimeout(10_000, () => finish(false))
		socket.once('data', (data) => finish(data.toString().startsWith('SSH-')))
		socket.once('close', () => finish(false))
		socket.once('error', () => finish(false))
	})
}

// A connection to SSH that never logs in. `closed` resolves once the VM has
// ended it, which sshd by itself only does after two minutes.
export function sshConnection(umbreld: TestVm) {
	return new Promise<{closed: Promise<void>}>((resolve, reject) => {
		const socket = net.connect({host: '127.0.0.1', port: umbreld.vm.sshPort})
		const closed = new Promise<void>((resolveClosed) => socket.once('close', () => resolveClosed()))
		socket.once('error', reject)
		// sshd has the connection once it has sent its banner
		socket.once('data', () => resolve({closed}))
	})
}

// Tries each way of logging in, in order and on one connection, and says which
// one the VM let in (`accepted` is its place in the list, undefined when none
// was) and which methods sshd offered. With `command`, that's then run and its
// output returned.
//
// One connection matters: sshd refuses a source for a while when its
// connections keep ending without authenticating (PerSourcePenalties), and
// every connection to a VM comes from the same source. Ways in that should be
// refused are checked ahead of one that works, so the connection still ends
// logged in. Rejects if the connection fails before it gets to logging in.
export function sshLogin(
	umbreld: TestVm,
	logins: Login[],
	{username = 'umbrel', command}: {username?: string; command?: string} = {},
) {
	return new Promise<{accepted: number | undefined; offered: string[]; output: string}>((resolve, reject) => {
		// Asking to log in with nothing comes first: sshd answers with the methods it offers
		let attempt = -2
		let offered: string[] = []
		const connection = new SshClient()
		connection.on('ready', () => {
			const accepted = attempt
			if (!command) {
				connection.end()
				return resolve({accepted, offered, output: ''})
			}
			connection.exec(command, (error, stream) => {
				if (error) {
					connection.end()
					return reject(error)
				}
				let output = ''
				stream.on('data', (data: Buffer) => (output += data.toString()))
				stream.stderr.on('data', (data: Buffer) => (output += data.toString()))
				stream.on('close', () => {
					connection.end()
					resolve({accepted, offered, output})
				})
			})
		})
		connection.on('error', (error) => {
			if ((error as {level?: string}).level === 'client-authentication') {
				resolve({accepted: undefined, offered, output: ''})
			} else {
				reject(error)
			}
		})
		// sshd dropping the connection as it restarts closes it without an error
		connection.on('close', () => reject(new Error('The SSH connection was closed')))
		connection.connect({
			host: '127.0.0.1',
			port: umbreld.vm.sshPort,
			username,
			// The time for the whole login, every way in that is tried included.
			// Three of them take an emulated Pi most of a minute.
			readyTimeout: 180_000,
			authHandler: (methodsLeft, partialSuccess, next) => {
				if (methodsLeft) offered = methodsLeft
				attempt++
				if (attempt === -1) return next({type: 'none', username})
				const login = logins[attempt]
				// ssh2 takes false to mean there is nothing left to try, which its types leave out
				if (!login) return next(false as unknown as AnyAuthMethod)
				if ('password' in login) return next({type: 'password', username, password: login.password})
				return next({type: 'publickey', username, key: login.key})
			},
		})
	})
}

// The same, once SSH is answering: a VM that is starting up, or whose SSH is
// being restarted, fails the connection before it gets to logging in. Keeps
// trying for as long as a Pi takes to start, which is the slowest of them.
export function sshLoginWhenListening(umbreld: TestVm, logins: Login[], options?: {command?: string}) {
	return pRetry(() => sshLogin(umbreld, logins, options), {retries: 6000, minTimeout: 500, maxTimeout: 500})
}

// Runs a command as root on a VM made without the harness's key, logging in
// and answering sudo with the one password. Returns what it printed.
export async function sshAsRootWithPassword(umbreld: TestVm, password: string, command: string) {
	const encodedCommand = Buffer.from(command).toString('base64')
	const login = await sshLoginWhenListening(umbreld, [{password}], {
		command: `echo '${password}' | sudo --stdin --prompt '' sh -c "echo ${encodedCommand} | base64 --decode | sh" 2>&1`,
	})
	if (login.accepted === undefined) throw new Error('SSH did not take the password')
	return login.output.trim()
}
