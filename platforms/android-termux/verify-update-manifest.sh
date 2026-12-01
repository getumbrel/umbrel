#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${1:-${UMBREL_ROOT:-$HOME/umbrel-on-android}}"
MOBY_ROOT="${2:-${MOBY_ROOT:-$HOME/moby-for-umbrel-on-android}}"
UMBREL_BRANCH="${3:-$(git -C "$ROOT" branch --show-current)}"
MOBY_BRANCH="${4:-$(git -C "$MOBY_ROOT" branch --show-current)}"
UMBREL_REF="${5:-origin/$UMBREL_BRANCH}"
MOBY_REF="${6:-origin/$MOBY_BRANCH}"
MANIFEST_REL="platforms/android-termux/protected-updates/current/manifest.json"
SIGNATURE_REL="platforms/android-termux/protected-updates/current/manifest.sig"
PUBLIC_KEY="$ROOT/platforms/android-termux/update-signing-public.pem"

say(){ printf '[update-verification] %s\n' "$*"; }
fail(){ printf '[update-verification][ERRO] %s\n' "$*" >&2; exit 1; }

[[ "$UMBREL_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$UMBREL_BRANCH" != *".."* ]] || fail "Branch Umbrel inválida."
[[ "$MOBY_BRANCH" =~ ^[A-Za-z0-9._/-]+$ && "$MOBY_BRANCH" != *".."* ]] || fail "Branch Moby inválida."
for bin in git jq openssl base64; do command -v "$bin" >/dev/null 2>&1 || fail "Ferramenta ausente: $bin"; done
[[ -f "$PUBLIC_KEY" ]] || fail "Chave pública de atualização ausente: $PUBLIC_KEY"
git -C "$ROOT" cat-file -e "$UMBREL_REF^{commit}" 2>/dev/null || fail "Referência Umbrel ausente: $UMBREL_REF"
git -C "$MOBY_ROOT" cat-file -e "$MOBY_REF^{commit}" 2>/dev/null || fail "Referência Moby ausente: $MOBY_REF"

TMP="$(mktemp -d)"
cleanup(){ rm -rf "$TMP"; }
trap cleanup EXIT

git -C "$ROOT" show "$UMBREL_REF:$MANIFEST_REL" > "$TMP/manifest.json" 2>/dev/null || fail "Manifesto assinado ausente."
git -C "$ROOT" show "$UMBREL_REF:$SIGNATURE_REL" > "$TMP/manifest.sig.b64" 2>/dev/null || fail "Assinatura ausente."
base64 -d "$TMP/manifest.sig.b64" > "$TMP/manifest.sig" 2>/dev/null || fail "Assinatura não está em Base64 válido."

openssl pkeyutl -verify -pubin -inkey "$PUBLIC_KEY" -rawin \
  -in "$TMP/manifest.json" -sigfile "$TMP/manifest.sig" >/dev/null 2>&1 || fail "Assinatura Ed25519 inválida."

jq -e \
  --arg umbrelBranch "$UMBREL_BRANCH" \
  --arg mobyBranch "$MOBY_BRANCH" \
  --arg umbrelRepo "brawlstarsarthurgg415-byte/umbrel-on-android" \
  --arg mobyRepo "brawlstarsarthurgg415-byte/moby-for-umbrel-on-android" \
  '
    .schemaVersion == 1 and
    .signatureAlgorithm == "Ed25519" and
    .branches.umbrel == $umbrelBranch and
    .branches.moby == $mobyBranch and
    .repositories.umbrel == $umbrelRepo and
    .repositories.moby == $mobyRepo and
    (.umbrelCommit | type == "string" and test("^[a-f0-9]{40}$")) and
    (.mobyCommit | type == "string" and test("^[a-f0-9]{40}$")) and
    (.previousSignedCodeCommit | type == "string" and test("^[a-f0-9]{40}$")) and
    (.issuedBy | type == "string" and length > 0) and
    (.issuedAt | type == "string" and length > 0) and
    (.justification | type == "string" and length > 0) and
    (.protectedPaths | type == "array") and
    (.tests | type == "array")
  ' "$TMP/manifest.json" >/dev/null || fail "Campos obrigatórios ou identidade do manifesto inválidos."

SIGNED_UMBREL_SHA="$(git -C "$ROOT" rev-parse "$UMBREL_REF^{commit}")"
SIGNED_MOBY_SHA="$(git -C "$MOBY_ROOT" rev-parse "$MOBY_REF^{commit}")"
MANIFEST_UMBREL_SHA="$(jq -r '.umbrelCommit' "$TMP/manifest.json")"
MANIFEST_MOBY_SHA="$(jq -r '.mobyCommit' "$TMP/manifest.json")"
PREVIOUS_CODE_SHA="$(jq -r '.previousSignedCodeCommit' "$TMP/manifest.json")"
[[ "$SIGNED_MOBY_SHA" == "$MANIFEST_MOBY_SHA" ]] || fail "O commit do Moby não corresponde ao manifesto assinado."
[[ "$(git -C "$ROOT" rev-parse "$SIGNED_UMBREL_SHA^")" == "$MANIFEST_UMBREL_SHA" ]] || fail "O pacote assinado não é o commit imediatamente anterior ao manifesto."
git -C "$ROOT" merge-base --is-ancestor "$PREVIOUS_CODE_SHA" "$MANIFEST_UMBREL_SHA" || fail "A referência anterior assinada não é ancestral do pacote."

# The signed package commit may add only its manifest and detached signature.
git -C "$ROOT" diff --quiet "$MANIFEST_UMBREL_SHA" "$SIGNED_UMBREL_SHA" -- . \
  ":(exclude)$MANIFEST_REL" ":(exclude)$SIGNATURE_REL" || fail "O commit de certificação contém alterações fora do pacote de manifesto."

protected_pattern='^(platforms/android-termux/(install\.sh|install-and-start\.sh|install-engine-release\.sh|update-mobile\.sh|backup-mobile\.sh|rollback-mobile-backup\.sh|recover-mobile-update\.sh|restore-mobile-backup\.sh|reset-mobile\.sh|console\.mjs|verify-update-manifest\.sh|update-signing-public\.pem)|\.github/workflows/(sign-android-termux-update|publish-android-termux-packages)\.yml)$'
EXPECTED_PROTECTED="$(git -C "$ROOT" diff --name-only "$PREVIOUS_CODE_SHA" "$MANIFEST_UMBREL_SHA" | grep -E "$protected_pattern" | sort || true)"
MANIFEST_PROTECTED="$(jq -r '.protectedPaths[]?' "$TMP/manifest.json" | sort)"
[[ "$EXPECTED_PROTECTED" == "$MANIFEST_PROTECTED" ]] || fail "A lista de arquivos protegidos alterados não corresponde ao histórico."

jq -e '
  (.tests | map(select(.status == "success") | .name)) as $passed |
  ["umbreld-typecheck", "runtime-tests", "backup-recovery", "ui-typecheck", "ui-build"] as $required |
  all($required[]; . as $name | $passed | index($name) != null)
' "$TMP/manifest.json" >/dev/null || fail "O manifesto não registra todos os testes obrigatórios como aprovados."

PROTECTED_COUNT="$(jq '.protectedPaths | length' "$TMP/manifest.json")"
JUSTIFICATION="$(jq -r '.justification' "$TMP/manifest.json")"
if (( PROTECTED_COUNT > 0 && ${#JUSTIFICATION} < 20 )); then
  fail "Alterações protegidas exigem justificativa de pelo menos 20 caracteres."
fi

say "Assinatura Ed25519, commits, arquivos protegidos e testes verificados."
say "Umbrel: $MANIFEST_UMBREL_SHA"
say "Moby:   $MANIFEST_MOBY_SHA"
say "Emitido por: $(jq -r '.issuedBy' "$TMP/manifest.json")"
