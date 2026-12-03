#!/data/data/com.termux/files/usr/bin/bash
# Read-only diagnostic for Umbrel Machines on Termux.
# It does not install packages, change settings, or start a virtual machine.
set -u

OUT="${TMPDIR:-$HOME}/umbrel-machines-doctor-$(date +%Y%m%d-%H%M%S).txt"
exec > >(tee "$OUT") 2>&1

section() { printf '\n===== %s =====\n' "$1"; }
check() {
  label="$1"; shift
  if command -v "$1" >/dev/null 2>&1; then
    printf '[FOUND] %s: %s\n' "$label" "$(command -v "$1")"
  else
    printf '[MISSING] %s: %s\n' "$label" "$1"
  fi
}
run_check() {
  label="$1"; shift
  printf '\n--- %s ---\n' "$label"
  "$@" 2>&1 || printf '[WARN] command returned non-zero: %s\n' "$label"
}

section "Umbrel Machines / Termux diagnostic"
printf 'Timestamp: %s\n' "$(date -Iseconds 2>/dev/null || date)"
printf 'Android model: %s\n' "$(getprop ro.product.model 2>/dev/null || echo unknown)"
printf 'Android release: %s\n' "$(getprop ro.build.version.release 2>/dev/null || echo unknown)"
printf 'Android API: %s\n' "$(getprop ro.build.version.sdk 2>/dev/null || echo unknown)"
printf 'Kernel: %s\n' "$(uname -a)"
printf 'Termux prefix: %s\n' "${PREFIX:-unknown}"
printf 'Termux home: %s\n' "$HOME"

section "Required executables"
check "QEMU ARM64 system emulator" qemu-system-aarch64
check "QEMU disk utility" qemu-img
check "VNC viewer helper (optional)" vncviewer
check "Clipboard utility (optional)" termux-clipboard-set

section "QEMU versions and capabilities"
if command -v qemu-system-aarch64 >/dev/null 2>&1; then
  run_check "QEMU version" qemu-system-aarch64 --version
  run_check "QEMU ARM machine models" qemu-system-aarch64 -machine help
  run_check "QEMU accelerators" qemu-system-aarch64 -accel help
  run_check "QEMU display backends" qemu-system-aarch64 -display help
  run_check "QEMU network devices" qemu-system-aarch64 -device help
else
  echo "[BLOCKED] QEMU ARM64 executable is not installed or not in PATH."
fi
if command -v qemu-img >/dev/null 2>&1; then
  run_check "QEMU image utility version" qemu-img --version
  run_check "QEMU image formats" qemu-img --help
fi

section "VM Lab Docker client and API"
check "Docker CLI (client only)" docker
if command -v docker >/dev/null 2>&1; then
  run_check "Docker CLI version" docker --version
  run_check "Docker Compose plugin version" docker compose version
  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:2375/_ping 2>/dev/null | grep -qx "OK"; then
    echo "[OK] Docker API in VM Lab answered /_ping."
    DOCKER_HOST="tcp://127.0.0.1:2375" run_check "Docker daemon info from VM Lab" docker info
  else
    echo "[BLOCKED] Docker API at 127.0.0.1:2375 did not answer. The VM may still be booting or unavailable."
  fi
else
  echo "[BLOCKED] Install the Docker CLI client; do not install/start a native Docker daemon in Termux."
fi

section "UEFI firmware candidates"
PREFIX_DIR="${PREFIX:-/data/data/com.termux/files/usr}"
for firmware in \
  "$PREFIX_DIR/share/qemu/edk2-aarch64-code.fd" \
  "$PREFIX_DIR/share/AAVMF/AAVMF_CODE.fd" \
  "$PREFIX_DIR/share/edk2/aarch64/QEMU_EFI.fd"; do
  if [ -r "$firmware" ]; then echo "[FOUND] UEFI code: $firmware"; else echo "[MISSING] UEFI code: $firmware"; fi
done
for firmware in \
  "$PREFIX_DIR/share/qemu/edk2-aarch64-vars.fd" \
  "$PREFIX_DIR/share/AAVMF/AAVMF_VARS.fd" \
  "$PREFIX_DIR/share/edk2/aarch64/QEMU_VARS.fd"; do
  if [ -r "$firmware" ]; then echo "[FOUND] UEFI vars: $firmware"; else echo "[MISSING] UEFI vars: $firmware"; fi
done

section "Resources"
printf '%s\n' "--- CPU ---"
getconf _NPROCESSORS_ONLN 2>/dev/null || true
printf '%s\n' "--- Memory ---"
grep -E 'MemTotal|MemAvailable|SwapTotal|SwapFree' /proc/meminfo 2>/dev/null || true
printf '%s\n' "--- Storage ---"
df -h "$HOME" 2>&1 || true
printf '%s\n' "--- Runtime permissions ---"
for path in "$HOME" "$HOME/.local/share" "$TMPDIR"; do
  [ -n "$path" ] || continue
  if [ -d "$path" ] && [ -w "$path" ]; then echo "[WRITABLE] $path"; else echo "[NOT WRITABLE OR MISSING] $path"; fi
done

section "Umbrel runtime configuration"
printf 'UMBREL_ANDROID_TERMUX=%s\n' "${UMBREL_ANDROID_TERMUX:-not-set}"
printf 'UMBREL_MACHINES_RUNTIME_DIR=%s\n' "${UMBREL_MACHINES_RUNTIME_DIR:-default}"
printf 'QEMU override=%s\n' "${UMBREL_QEMU_SYSTEM_AARCH64:-default}"
printf 'QEMU image override=%s\n' "${UMBREL_QEMU_IMG:-default}"

section "Result"
if command -v qemu-system-aarch64 >/dev/null 2>&1 && command -v qemu-img >/dev/null 2>&1; then
  echo "QEMU executables are present. This diagnostic does not prove that a guest boots."
else
  echo "QEMU runtime is incomplete. Install or repair the missing Termux packages before testing a guest."
fi
echo "Report saved to: $OUT"
if command -v termux-clipboard-set >/dev/null 2>&1; then
  termux-clipboard-set < "$OUT" && echo "[OK] Report copied to clipboard."
else
  echo "[INFO] Clipboard utility not found; report remains at $OUT."
fi
