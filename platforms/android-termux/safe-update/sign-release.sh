#!/usr/bin/env bash
# CI: sign-release.sh KEY BUILD OUTDIR [SRC_DIR]   (no SRC_DIR = git archive of HEAD)
set -euo pipefail
key="$1"; build="$2"; out="$3"; src="${4:-}"
[[ "$build" =~ ^[0-9]+$ ]] || { echo "build precisa ser número"; exit 1; }
version="$(date -u +%Y.%m.%d).$build"
file="umbrel-android-$version.tar.gz"
stage="$(mktemp -d)"; mkdir -p "$out"
if [[ -n "$src" ]]; then cp -a "$src"/. "$stage"/
else git archive HEAD -- . ':(exclude)clients' | tar -x -C "$stage"; fi
printf '%s\n' "$build" > "$stage/BUILD"; printf '%s\n' "$version" > "$stage/VERSION"
tar -czf "$out/$file" --owner=0 --group=0 -C "$stage" .
sha="$(sha256sum "$out/$file" | cut -d' ' -f1)"
printf 'build=%s\nversion=%s\ncommit=%s\nfile=%s\nsha256=%s\n' "$build" "$version" \
  "$(git rev-parse HEAD 2>/dev/null || echo none)" "$file" "$sha" > "$out/release.txt"
rm -f "$out/release.txt.sig"
ssh-keygen -Y sign -f "$key" -n umbrel-android-release "$out/release.txt" >/dev/null
echo "assinado: $out/$file ($sha)"
