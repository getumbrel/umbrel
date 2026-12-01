#!/usr/bin/env bash
set -Eeuo pipefail
QEMU="${QEMU_SYSTEM_AARCH64:-qemu-system-aarch64}"
QEMU_IMG="${QEMU_IMG:-qemu-img}"
CODE="${QEMU_AARCH64_CODE:-/usr/share/AAVMF/AAVMF_CODE.fd}"
VARS="${QEMU_AARCH64_VARS:-/usr/share/AAVMF/AAVMF_VARS.fd}"
command -v "$QEMU" >/dev/null
command -v "$QEMU_IMG" >/dev/null
test -s "$CODE"
test -s "$VARS"
TMP="$(mktemp -d)"
PID=""
cleanup() {
  if [[ -n "$PID" ]]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
"$QEMU_IMG" create -f qcow2 "$TMP/disk.qcow2" 512M >/dev/null
cp "$VARS" "$TMP/vars.fd"
"$QEMU" \
  -machine virt -cpu max -accel tcg -m 512 -smp 1 \
  -drive if=none,id=umbrel-disk,format=qcow2,file="$TMP/disk.qcow2" \
  -device virtio-blk-device,drive=umbrel-disk \
  -netdev user,id=net0 -device virtio-net-device,netdev=net0 \
  -display none -vnc "unix:$TMP/display.sock" \
  -serial "file:$TMP/serial.log" -monitor none \
  -qmp "unix:$TMP/qmp.sock,server=on,wait=off" \
  -drive if=pflash,format=raw,readonly=on,file="$CODE" \
  -drive if=pflash,format=raw,file="$TMP/vars.fd" \
  >"$TMP/qemu.stdout" 2>"$TMP/qemu.stderr" &
PID=$!
for _ in $(seq 1 100); do
  [[ -S "$TMP/qmp.sock" && -S "$TMP/display.sock" ]] && break
  kill -0 "$PID" 2>/dev/null || { cat "$TMP/qemu.stderr"; exit 1; }
  sleep 0.1
done
[[ -S "$TMP/qmp.sock" && -S "$TMP/display.sock" ]] || { cat "$TMP/qemu.stderr"; exit 1; }
python3 - "$TMP/qmp.sock" <<'PY'
import json, socket, sys, time
s=socket.socket(socket.AF_UNIX)
s.settimeout(5)
s.connect(sys.argv[1])
f=s.makefile("rwb", buffering=0)
greeting=json.loads(f.readline())
assert "QMP" in greeting, greeting
def command(name):
    f.write((json.dumps({"execute":name})+"\r\n").encode())
    while True:
        response=json.loads(f.readline())
        if "event" in response:
            continue
        if "error" in response:
            raise RuntimeError(response["error"])
        return response
command("qmp_capabilities")
status=command("query-status")["return"]
assert status["status"] in ("running","prelaunch"), status
command("stop")
time.sleep(0.1)
paused=command("query-status")["return"]
assert paused["status"] == "paused", paused
command("cont")
command("system_reset")
s.close()
PY
echo "QEMU ARM64 TCG + QCOW2 + UEFI + VNC socket + QMP pause/resume/reset: PASS"
