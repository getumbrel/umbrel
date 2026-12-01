#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
UMBREL_ROOT="$TMP/umbrel"
MOBY_ROOT="$TMP/moby"
UMBREL_BRANCH="feature/android-termux-machines-safe-updater"
MOBY_BRANCH="android-termux"
MANIFEST_DIR="$UMBREL_ROOT/platforms/android-termux/protected-updates/current"
MANIFEST="$MANIFEST_DIR/manifest.json"
SIGNATURE="$MANIFEST_DIR/manifest.sig"

mkdir -p "$UMBREL_ROOT/platforms/android-termux" "$MANIFEST_DIR" "$MOBY_ROOT"
cp "$ROOT_DIR/platforms/android-termux/verify-update-manifest.sh" "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh"
cp "$ROOT_DIR/platforms/android-termux/update-signing-public.pem" "$UMBREL_ROOT/platforms/android-termux/update-signing-public.pem"
chmod +x "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh"

git_init(){
  local dir="$1" branch="$2"
  git -C "$dir" init -q -b "$branch"
  git -C "$dir" config user.email test@example.invalid
  git -C "$dir" config user.name "Update verifier test"
  printf 'initial\n' > "$dir/source.txt"
  git -C "$dir" add source.txt
  git -C "$dir" commit -qm initial
}
git_init "$UMBREL_ROOT" "$UMBREL_BRANCH"
git_init "$MOBY_ROOT" "$MOBY_BRANCH"

openssl genpkey -algorithm ED25519 -out "$TMP/private.pem" >/dev/null 2>&1
openssl pkey -in "$TMP/private.pem" -pubout -out "$TMP/public.pem" >/dev/null 2>&1
cp "$TMP/public.pem" "$UMBREL_ROOT/platforms/android-termux/update-signing-public.pem"
git -C "$UMBREL_ROOT" add platforms/android-termux/update-signing-public.pem
git -C "$UMBREL_ROOT" commit -qm "pin test public key"
CODE_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
PREVIOUS_CODE_SHA="$CODE_SHA"
PROTECTED_JSON="[]"
MOBY_SHA="$(git -C "$MOBY_ROOT" rev-parse HEAD)"

write_manifest(){
  mkdir -p "$MANIFEST_DIR"
  jq -n \
    --arg umbrelBranch "$UMBREL_BRANCH" \
    --arg mobyBranch "$MOBY_BRANCH" \
    --arg umbrelCommit "$CODE_SHA" \
    --arg mobyCommit "$MOBY_SHA" \
    --arg previous "$PREVIOUS_CODE_SHA" \
    --argjson protectedPaths "$PROTECTED_JSON" \
    '{
      schemaVersion: 1,
      signatureAlgorithm: "Ed25519",
      branches: {umbrel: $umbrelBranch, moby: $mobyBranch},
      repositories: {
        umbrel: "brawlstarsarthurgg415-byte/umbrel-on-android",
        moby: "brawlstarsarthurgg415-byte/moby-for-umbrel-on-android"
      },
      umbrelCommit: $umbrelCommit,
      mobyCommit: $mobyCommit,
      previousSignedCodeCommit: $previous,
      protectedPaths: $protectedPaths,
      justification: "Automated verifier integration test with isolated temporary repositories.",
      issuedBy: "test",
      issuedAt: "2026-11-30T00:00:00Z",
      tests: [
        {name: "umbreld-typecheck", status: "success"},
        {name: "runtime-tests", status: "success"},
        {name: "backup-recovery", status: "success"},
        {name: "ui-typecheck", status: "success"},
        {name: "ui-build", status: "success"}
      ]
    }' > "$MANIFEST"
  openssl pkeyutl -sign -rawin -inkey "$TMP/private.pem" -in "$MANIFEST" -out "$TMP/signature.bin"
  base64 -w 0 "$TMP/signature.bin" > "$SIGNATURE"
  printf '\n' >> "$SIGNATURE"
}

git -C "$UMBREL_ROOT" checkout -qb "certify/test"
write_manifest
git -C "$UMBREL_ROOT" add platforms/android-termux/protected-updates/current
git -C "$UMBREL_ROOT" commit -qm "signed test package"
git -C "$UMBREL_ROOT" checkout -q "$UMBREL_BRANCH"
git -C "$UMBREL_ROOT" merge --no-ff -qm "merge signed test package" "certify/test"
SIGNED_UMBREL_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
git -C "$UMBREL_ROOT" update-ref "refs/remotes/origin/$UMBREL_BRANCH" "$SIGNED_UMBREL_SHA"
git -C "$MOBY_ROOT" update-ref "refs/remotes/origin/$MOBY_BRANCH" "$MOBY_SHA"

bash "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$UMBREL_ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
  "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" >/dev/null

# A modified detached signature must never be accepted.
git -C "$UMBREL_ROOT" reset --hard "$CODE_SHA" >/dev/null
write_manifest
printf 'invalid-signature\n' > "$SIGNATURE"
git -C "$UMBREL_ROOT" add platforms/android-termux/protected-updates/current
git -C "$UMBREL_ROOT" commit -qm "tampered signature"
TAMPERED_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
git -C "$UMBREL_ROOT" update-ref "refs/remotes/origin/$UMBREL_BRANCH" "$TAMPERED_SHA"
if bash "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$UMBREL_ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
  "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" >/dev/null 2>&1; then
  echo "ERROR: tampered signature was accepted" >&2
  exit 1
fi

# A valid Umbrel signature cannot authorize a different Moby commit.
git -C "$UMBREL_ROOT" reset --hard "$CODE_SHA" >/dev/null
write_manifest
git -C "$UMBREL_ROOT" add platforms/android-termux/protected-updates/current
git -C "$UMBREL_ROOT" commit -qm "valid signature for pinned Moby"
SIGNED_UMBREL_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
git -C "$UMBREL_ROOT" update-ref "refs/remotes/origin/$UMBREL_BRANCH" "$SIGNED_UMBREL_SHA"
printf 'new moby commit\n' >> "$MOBY_ROOT/source.txt"
git -C "$MOBY_ROOT" add source.txt
git -C "$MOBY_ROOT" commit -qm "new Moby revision"
NEW_MOBY_SHA="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
git -C "$MOBY_ROOT" update-ref "refs/remotes/origin/$MOBY_BRANCH" "$NEW_MOBY_SHA"
if bash "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$UMBREL_ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
  "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" >/dev/null 2>&1; then
  echo "ERROR: mismatched Moby commit was accepted" >&2
  exit 1
fi


# Protected updater files must be listed exactly in the signed package.
git -C "$MOBY_ROOT" reset --hard "$MOBY_SHA" >/dev/null
git -C "$MOBY_ROOT" update-ref "refs/remotes/origin/$MOBY_BRANCH" "$MOBY_SHA"
git -C "$UMBREL_ROOT" reset --hard "$CODE_SHA" >/dev/null
mkdir -p "$UMBREL_ROOT/platforms/android-termux"
printf 'protected updater revision\n' > "$UMBREL_ROOT/platforms/android-termux/update-mobile.sh"
git -C "$UMBREL_ROOT" add platforms/android-termux/update-mobile.sh
git -C "$UMBREL_ROOT" commit -qm "change protected updater"
PREVIOUS_CODE_SHA="$CODE_SHA"
CODE_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
PROTECTED_JSON="[]"
write_manifest
git -C "$UMBREL_ROOT" add platforms/android-termux/protected-updates/current
git -C "$UMBREL_ROOT" commit -qm "omit protected path from manifest"
BAD_PROTECTED_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
git -C "$UMBREL_ROOT" update-ref "refs/remotes/origin/$UMBREL_BRANCH" "$BAD_PROTECTED_SHA"
if bash "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$UMBREL_ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
  "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" >/dev/null 2>&1; then
  echo "ERROR: missing protected path declaration was accepted" >&2
  exit 1
fi

git -C "$UMBREL_ROOT" reset --hard "$CODE_SHA" >/dev/null
PROTECTED_JSON='["platforms/android-termux/update-mobile.sh"]'
write_manifest
git -C "$UMBREL_ROOT" add platforms/android-termux/protected-updates/current
git -C "$UMBREL_ROOT" commit -qm "certify protected updater path"
GOOD_PROTECTED_SHA="$(git -C "$UMBREL_ROOT" rev-parse HEAD)"
git -C "$UMBREL_ROOT" update-ref "refs/remotes/origin/$UMBREL_BRANCH" "$GOOD_PROTECTED_SHA"
bash "$UMBREL_ROOT/platforms/android-termux/verify-update-manifest.sh" \
  "$UMBREL_ROOT" "$MOBY_ROOT" "$UMBREL_BRANCH" "$MOBY_BRANCH" \
  "origin/$UMBREL_BRANCH" "origin/$MOBY_BRANCH" >/dev/null

echo "Ed25519 signature + branch identity + protected package + test attestation: PASS"
