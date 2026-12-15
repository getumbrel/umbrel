import semver from 'semver'

// Anyone updating from a version before this one sees What's New. A pre-release counts as earlier
// than its release, so 2.1 beta testers see it again with the slides added since their beta.
const WHATS_NEW_PREVIOUS_VERSION_SEMVER_CUTOFF = '2.1.0'
export const WHATS_NEW_VERSION_NAME = 'umbrelOS 2.1'

export function shouldShowWhatsNew(previousVersion?: string) {
	if (!previousVersion) return false

	const coercedPreviousVersion = semver.coerce(previousVersion, {includePrerelease: true})
	if (!coercedPreviousVersion) return false

	return semver.lt(coercedPreviousVersion, WHATS_NEW_PREVIOUS_VERSION_SEMVER_CUTOFF)
}
