# Termux Machines backend: implementation gate

## Current state

The original Machines module is not a standalone QEMU command wrapper. It calls libvirt/virsh for domain lifecycle, guest IP leases, managed NAT networks, firewall rules, LAN bridging, storage mounts, TPM state, USB host devices, snapshots and resource statistics. The existing Termux runtime does not provide that host stack.

The current built-in Android image is **Android 13 via Waydroid**. Its catalog record downloads an Ubuntu ARM64 cloud image and runs a cloud-init command to install Waydroid. It is not a bootable Android guest image.

## Android guest image requirement

A standalone Android ARM64 guest needs a matched image set (kernel/boot artifacts, ramdisk, system and vendor partitions) plus a QEMU machine configuration and display/input/network integration. Do not point the Android catalog record at an Ubuntu image and describe it as a standalone Android VM.

AOSP documents Cuttlefish ARM64 artifacts as an ARM64-only phone image ZIP paired with a host package from the same build. Its normal ARM64 host setup checks for KVM at /dev/kvm. Termux on a phone must not assume that interface exists. If it does not, a TCG-capable QEMU launch path and a compatible guest build must be validated separately.

## Required implementation sequence

1. Add a Termux QEMU backend behind an explicit capability probe. Do not set Machines available merely because qemu-system-aarch64 exists.
2. Implement the lifecycle and state operations consumed by the existing Machines API: create/import, start, stop, pause/resume, delete, state, disk sizing/usage, console display and persistent process recovery.
3. Replace libvirt-only network assumptions with an explicitly documented SLIRP/NAT mode. Do not claim bridged LAN, host USB passthrough, TPM, snapshots or guest DHCP leases until implemented.
4. Wire the backend into the existing Machines service and UI data contract; keep the same panel rather than creating a disconnected prototype.
5. Add an Android ARM64 image only after its complete artifact set, hashes, boot arguments and QEMU machine profile are pinned. A CI smoke boot must reach Android's completed-boot signal before the catalog entry is advertised as supported.
6. Add automated tests for backend lifecycle, crash recovery, image validation and console connection. Real-device performance and boot validation remain separate.

## Do not mark ready

Until all six steps pass, Machines must continue reporting virtualization unavailable on Termux. This is preferable to showing a VM catalog that cannot start or risks damaging Umbrel's main service.
