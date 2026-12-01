# Android/Termux hybrid runtime architecture

## Goal

Keep the original Umbrel UI and tRPC API while selecting an execution backend per app or machine. Android/Termux must never report a workload as running unless its backend has actually started it.

## Execution classes

1. **Native Termux** — ARM64 command-line services that can run in the Termux userspace, use supported Termux packages, and do not require Docker, systemd, privileged mounts, host networking, or unavailable Android permissions.
2. **Linux userspace compatibility** — workloads that can run inside a managed proot-style Linux rootfs. This is process/userspace compatibility, not a virtual machine and not a security boundary.
3. **Virtual machine** — a guest OS started by a supported QEMU backend. Prefer KVM only when Android exposes a usable `/dev/kvm`; otherwise QEMU TCG is software emulation and may be too slow. Do not promise VM support until the binary, storage, networking, console, lifecycle, and resource limits are tested on-device.
4. **Unsupported** — Docker/Compose workloads or privileged workloads for which no compatible backend exists. Explain the missing capability in the UI and preserve the app's data.

## Required interfaces

- `RuntimeAdapter`: probe capabilities, validate a workload, install, start, stop, restart, uninstall, report state, and collect resource usage.
- `NativeTermuxAdapter`: launch supervised Termux processes and manage their logs, environment, data directory, and ports.
- `LinuxUserspaceAdapter`: manage a dedicated rootfs and run compatible userspace services without claiming kernel isolation.
- `QemuVmAdapter`: manage guest images, QEMU process lifecycle, console, networking, and resource usage.
- `RuntimeRouter`: classify a workload from an explicit runtime declaration and select only a backend that passes validation.

## App manifest contract

Runtime selection must be explicit and deterministic **per component**, not per app. The `runtimeComponents` manifest field can declare multiple independently routed components in one app. Each component declares an ID, runtime (`native-termux`, `linux-userspace`, or `qemu-vm`), architecture, entrypoint, arguments, dependencies, and ports. The runtime planner checks each component independently; an unavailable backend marks only that component unsupported and never moves sibling components into another runtime. Do not infer that a Docker Compose app can be translated into a native Termux app merely because its image is ARM64.

## Safety and data rules

- Probe capabilities at startup and expose them through tRPC.
- Validate before download or installation; unsupported workloads must fail early with a human-readable reason.
- Never run app-provided shell scripts outside the selected runtime.
- Keep each runtime's data in a separate managed directory.
- Back up before migration between runtimes; never silently delete or convert existing app data.
- Report CPU/memory only from a valid sampler; never display NaN as a measurement.
- Do not expose host reboot, privileged mounts, host firewall changes, or host filesystem mutation to Termux workloads.

## Delivery sequence

1. Stabilize Android CPU sampling and publish accurate capability reporting.
2. Add runtime adapters and a native Termux process supervisor; connect the per-component planner to install/start/stop lifecycle.
3. Define and test a small native app package format; do not claim compatibility with the full Umbrel Docker app catalog.
4. Add a proot Linux userspace backend for compatible Linux services.
5. Prototype QEMU system emulation and test a small ARM64 guest image; advertise VM support only after boot, console, storage, networking, stop, and restart pass on the target phone.
6. Integrate runtime selection and status into the existing Umbrel app and Machines UI.

## Current limitations

The manifest schema and planner now support declaring and independently classifying multiple runtime components in one app. **This is not yet an execution backend**: the existing app lifecycle still uses Docker Compose and app scripts, and does not yet start the declared components through native Termux, proot, or QEMU adapters. The current Android/Termux compatibility mode starts the original Umbreld API but deliberately does not start Docker apps or libvirt Machines. The current Machines implementation requires QEMU plus libvirt/virsh and host facilities that are not available in the existing Termux mode. Therefore the full Umbrel Docker catalog and full VM lifecycle are not yet supported.
