/**
 * The last visited Files path is per-user, per-tab state: it lets the Dock and
 * Cmdk reopen Files where the user left off. Keying sessionStorage by the
 * account id keeps the state with its owner, so signing in as another user in
 * the same tab never inherits (or leaks) someone else's location. Readers fall
 * back to the Files home route when there is no entry for the current user.
 */
export function getLastFilesPath(userId: string | undefined): string | null {
	return userId ? sessionStorage.getItem(`lastFilesPath:${userId}`) : null
}

export function setLastFilesPath(userId: string | undefined, path: string): void {
	if (userId) sessionStorage.setItem(`lastFilesPath:${userId}`, path)
}

/**
 * Where opening Files lands: the last visited path, else the account's home
 * (`/files/Home` for the owner, `/files/Users/<name>` for a member). Going there
 * directly, rather than to `/files` and its redirect, means the Files already
 * rendered ahead at that place is shown as it is, with no hop in between.
 */
export function getFilesEntryPath(user: {userId?: string; homePath?: string} | undefined): string {
	const last = getLastFilesPath(user?.userId)
	if (last) return last
	// Until the account is known its home isn't either: /files redirects there
	return user?.userId ? `/files${user.homePath ?? '/Home'}` : '/files'
}
