# Umbrel Android Runtime (MVP)

This directory starts the first compatibility layer for running supported
background services in native Termux.

## What exists now

- A small Node.js process supervisor.
- Per-service JSON configuration.
- Start, stop, restart, status, list and log commands.
- Detached processes, per-service log files and PID state.
- Commands are launched with argument arrays and `shell: false`.

## Important limitations

This is **not Docker Engine**, not a full OCI runtime, not systemd and not a
security boundary. It does not create containers, namespaces, cgroups, virtual
networks or filesystem isolation. A managed process runs with the permissions
available to Termux.

The MVP deliberately does not attempt to run arbitrary Docker images. OCI
image support and adapters for Umbrel services will be separate steps, with
explicit compatibility checks.

## Requirements

- Termux installed from a supported distribution.
- Node.js available as `node` (Node 20+ recommended).
- Run commands from the repository checkout.

## Initialize

```sh
node platforms/android-termux/runtime/runtime.mjs init
```

## Add a sample service

Copy the example to the runtime's service directory and edit its executable
path if your Termux prefix differs:

```sh
mkdir -p "$HOME/.local/share/umbrel-android/services"
cp platforms/android-termux/runtime/examples/hello.json \
  "$HOME/.local/share/umbrel-android/services/hello.json"
```

The sample uses the common Termux Node path. Confirm it exists first:

```sh
command -v node
```

If it differs, change `command` in the JSON to the absolute path printed by
that command.

## Manage services

```sh
node platforms/android-termux/runtime/runtime.mjs start hello
node platforms/android-termux/runtime/runtime.mjs status
node platforms/android-termux/runtime/runtime.mjs logs hello
node platforms/android-termux/runtime/runtime.mjs stop hello
```

Runtime files are stored under
`$HOME/.local/share/umbrel-android/`. Set
`UMBREL_ANDROID_HOME` to use another private directory.

## Next milestones

1. Add automated tests for process lifecycle and stale PID state.
2. Add a capability probe for Termux, PRoot-Distro and Android restrictions.
3. Define an app/service adapter API for Umbrel's backend.
4. Evaluate OCI image unpacking and compatible workload execution separately.
5. Connect only Umbrel features that pass the Android compatibility tests.
