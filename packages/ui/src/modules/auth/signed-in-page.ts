// Whether this page has been signed in since it loaded.
//
// A page that has had a session holds what that session left in memory: the
// Files clipboard and the rest of its store, warmed data, the window layer's
// bookkeeping. Signing out here reloads, so none of it reaches the login page.
// A sign-out somewhere else (another tab) is only noticed here later, as a page
// that is suddenly signed out; it then reloads on its way to the login page
// too (RedirectLogin), and signing in without a reload (softLogin) is only for
// a page that has never had a session.

let signedIn = false

/** Called whenever the server says this page is signed in */
export function noteSignedIn() {
	signedIn = true
}

export function hasBeenSignedIn() {
	return signedIn
}
