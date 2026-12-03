# Termux Machines backend: implementation gate

## Current state

The original Machines module is not a standalone QEMU command wrapper. The Termux branch now has a direct ARM64 QEMU/TCG path for machine start, QMP control, process state, and qemu-img disk operations. It does not provide the normal libvirt daemon or Linux host networking stack.

The direct Termux path attaches QEMU user-mode networking per guest. Therefore `reconcileNetwork()` must return early on Termux rather than entering the Linux-only `virsh net-create` path. This avoids the reported `ENOENT: virsh` failure without pretending that Android can create a Linux bridge.

The current built-in Android image is **Android 13 via Waydroid**. Its catalog record downloads an Ubuntu ARM64 cloud image and runs a cloud-init command to install Waydroid. It is not a bootable Android guest image.

## Android guest image requirement

A standalone Android ARM64 guest needs a matched image set (kernel/boot artifacts, ramdisk, system and vendor partitions) plus a QEMU machine configuration and display/input/network integration. Do not point the Android catalog record at an Ubuntu image and describe it as a standalone Android VM.

AOSP documents Cuttlefish ARM64 artifacts as an ARM64-only phone image ZIP paired with a host package from the same build. Its normal ARM64 host setup checks for KVM at /dev/kvm. Termux on a phone must not assume that interface exists. If it does not, a TCG-capable QEMU launch path and a compatible guest build must be validated separately.

## Required implementation sequence

1. The branch already has an explicit QEMU ARM64/TCG capability probe and a direct start/stop/pause/resume path.
2. The Termux network reconciliation path now skips libvirt and relies on QEMU user-mode networking per guest; bridged LAN and DHCP lease management remain unsupported.
3. Continue validating persistent process recovery, QMP lifecycle, guest display/console, disk operations and Android background execution.
4. Keep unsupported features explicit: bridged LAN, host USB passthrough, TPM, live snapshots and guest DHCP leases.
5. Add an Android ARM64 image only after its complete artifact set, hashes, boot arguments and QEMU machine profile are pinned. A CI smoke boot must reach Android's completed-boot signal before the catalog entry is advertised as supported.
6. Run automated tests and a real-device QEMU smoke test on the target phone. Linux CI alone does not prove Android/Termux compatibility.

## Do not mark ready

Until all six steps pass, Machines must continue reporting virtualization unavailable on Termux. This is preferable to showing a VM catalog that cannot start or risks damaging Umbrel's main service.
