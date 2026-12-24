#!/usr/bin/env bash
# CI gate: blocks releases whose scripts could damage user data. Exit 1 = do not release.
# A line may be allowed with a trailing comment:  # policy-ok: <reason>
set -uo pipefail
cd "$(dirname "$0")/../../.."
fail=0
mapfile -t files < <(git ls-files 'platforms/android-termux/*.sh' 'platforms/android-termux/**/*.sh' 'platforms/android-termux/*.mjs' 'platforms/android-termux/**/*.mjs' \
  | grep -v -e '/safe-update/tests/' -e '/safe-update/policy-check.sh' | sort -u)
for f in "${files[@]}"; do
  [[ "$f" == *.sh ]] && ! bash -n "$f" 2>/dev/null && { echo "SINTAXE: $f"; fail=1; }
  while IFS= read -r hit; do
    [[ "$hit" == *"policy-ok:"* ]] && continue
    echo "PERIGOSO: $f: $hit"; fail=1
  done < <(grep -nE 'reset --hard|git( +-C +[^ ]+)? +clean +-[a-zA-Z]*[fx]|rm +-[a-zA-Z]*r[a-zA-Z]* +("?\$HOME"?|~)/?("| |$)|rm +-[a-zA-Z]*r[a-zA-Z]*[^#]*umbrel-data|mkfs|dd +if=.*of=/dev' "$f" || true)
done
(( fail == 0 )) && echo "política OK (${#files[@]} arquivos)"
exit $fail
