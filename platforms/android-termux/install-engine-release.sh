#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${1:-${UMBREL_ROOT:-$HOME/umbrel-on-android}}"
MOBY_ROOT="${2:-${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}}"
DEST="${3:-$MOBY_ROOT/dist/termux-engine}"
PUBLIC_KEY="$ROOT/platforms/android-termux/update-signing-public.pem"
API_URL="https://api.github.com/repos/brawlstarsarthurgg415-byte/umbrel-on-android/releases?per_page=20"

say(){ printf '[Termux Engine Release] %s\n' "$*"; }
fail(){ printf '[Termux Engine Release][ERRO] %s\n' "$*" >&2; return 1; }

for bin in curl jq openssl sha256sum od install git; do
  command -v "$bin" >/dev/null 2>&1 || { fail "Ferramenta ausente: $bin"; exit 1; }
done
[[ -s "$PUBLIC_KEY" ]] || { fail "Chave pública de assinatura ausente."; exit 1; }

UMBREL_BRANCH="$(git -C "$ROOT" branch --show-current)"
MOBY_BRANCH="$(git -C "$MOBY_ROOT" branch --show-current)"
UMBREL_SHA="$(git -C "$ROOT" rev-parse HEAD)"
MOBY_SHA="$(git -C "$MOBY_ROOT" rev-parse HEAD)"
RELEASES="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$API_URL")"
RELEASE="$(jq -c '[.[] | select(.draft == false and .prerelease == false) | select(.tag_name | startswith("android-termux-package-"))] | first // empty' <<<"$RELEASES")"
if [[ -z "$RELEASE" ]]; then
  say "Nenhum pacote CI publicado; o instalador pode compilar a partir do código já verificado."
  exit 2
fi

TMP="$(mktemp -d)"
cleanup(){ rm -rf "$TMP"; }
trap cleanup EXIT

asset_url(){
  jq -r --arg name "$1" '.assets[] | select(.name == $name) | .browser_download_url' <<<"$RELEASE" | head -n1
}
for asset in manifest.json manifest.sig SHA256SUMS termux-engine-android-arm64; do
  url="$(asset_url "$asset")"
  [[ -n "$url" && "$url" != "null" ]] || { fail "Asset ausente no release: $asset"; exit 1; }
  curl -fLsS "$url" -o "$TMP/$asset" || { fail "Falha ao baixar $asset"; exit 1; }
done

openssl pkeyutl -verify -pubin -inkey "$PUBLIC_KEY" -rawin \
  -in "$TMP/manifest.json" -sigfile "$TMP/manifest.sig" >/dev/null 2>&1 || {
    fail "Assinatura Ed25519 do pacote inválida."
    exit 1
  }

jq -e \
  --arg umbrelBranch "$UMBREL_BRANCH" \
  --arg mobyBranch "$MOBY_BRANCH" \
  --arg umbrelSha "$UMBREL_SHA" \
  --arg mobySha "$MOBY_SHA" \
  '
    .schemaVersion == 1 and
    .signatureAlgorithm == "Ed25519" and
    .platform == "android-termux-aarch64" and
    .repositories.umbrel == "brawlstarsarthurgg415-byte/umbrel-on-android" and
    .repositories.moby == "brawlstarsarthurgg415-byte/moby-for-umbrel-on-android" and
    .branches.umbrel == $umbrelBranch and
    .branches.moby == $mobyBranch and
    .umbrelCommit == $umbrelSha and
    .mobyCommit == $mobySha and
    (.files["termux-engine-android-arm64"] | type == "string" and test("^[a-f0-9]{64}$")) and
    (.files["umbrel-android-termux.tar.gz"] | type == "string" and test("^[a-f0-9]{64}$")) and
    (.justification | type == "string" and length >= 20) and
    (.issuedBy | type == "string" and length > 0) and
    (.issuedAt | type == "string" and length > 0) and
    (.workflowRun | type == "string" and startswith("https://github.com/")) and
    (.tests | type == "array") and
    (.tests | map(select(.status == "success") | .name)) as $passed |
    ["umbreld-typecheck", "runtime-tests", "backup-recovery", "signed-update-verification", "ui-typecheck", "ui-build", "moby-engine-tests", "moby-engine-android-build"] as $required |
    all($required[]; . as $name | $passed | index($name) != null)
  ' "$TMP/manifest.json" >/dev/null || {
    say "O release não corresponde aos commits locais ou tem manifesto inválido."
    exit 2
  }

(
  cd "$TMP"
  sha256sum -c SHA256SUMS >/dev/null
) || { fail "Checksum dos assets do release não confere."; exit 1; }
EXPECTED_HASH="$(jq -r '.files["termux-engine-android-arm64"]' "$TMP/manifest.json")"
ACTUAL_HASH="$(sha256sum "$TMP/termux-engine-android-arm64" | awk '{print $1}')"
[[ "$EXPECTED_HASH" == "$ACTUAL_HASH" ]] || { fail "Hash do binário Android divergente."; exit 1; }
ELF_MACHINE="$(od -An -t x1 -j18 -N2 "$TMP/termux-engine-android-arm64" | tr -d ' \n')"
[[ "$ELF_MACHINE" == "b700" ]] || { fail "O asset não é um executável ELF AArch64."; exit 1; }

mkdir -p "$(dirname "$DEST")"
install -m 0755 "$TMP/termux-engine-android-arm64" "$DEST.tmp.$$"
mv -f "$DEST.tmp.$$" "$DEST"
say "Binário Android ARM64 assinado e verificado instalado em $DEST"
say "Umbrel: $UMBREL_SHA"
say "Moby:   $MOBY_SHA"
