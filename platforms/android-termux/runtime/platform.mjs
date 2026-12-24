#!/usr/bin/env node
/**
 * Detects host capabilities for the Umbrel Android compatibility layer.
 * Detection only: it does not install, start, or modify system services.
 */
import os from "node:os";
import { spawnSync } from "node:child_process";

function commandExists(command) {
  const result = spawnSync("sh", ["-c", "command -v " + command], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  });
  return result.status === 0;
}

const isTermux = Boolean(process.env.PREFIX?.includes("com.termux")) ||
  Boolean(process.env.TERMUX_VERSION);
const report = {
  platform: isTermux ? "android-termux" : process.platform,
  detectedAt: new Date().toISOString(),
  host: {
    os: os.type(),
    release: os.release(),
    architecture: process.arch,
    node: process.version,
    termux: isTermux
  },
  capabilities: {
    processSupervisor: true,
    nativeTermuxCommands: true,
    prootDistro: commandExists("proot-distro"),
    dockerCli: commandExists("docker"),
    systemd: commandExists("systemctl"),
    dbusDaemon: commandExists("dbus-daemon"),
    termuxApi: commandExists("termux-battery-status"),
    curl: commandExists("curl"),
    git: commandExists("git")
  },
  notes: {
    dockerCli: "A Docker CLI executable does not prove that a Docker daemon or container isolation is available.",
    prootDistro: "PRoot can run compatible Linux userlands, but it is not a replacement for kernel namespaces, cgroups, or Docker isolation.",
    systemd: "A systemctl executable does not prove that systemd is PID 1 or that system services can be managed."
  }
};

const json = process.argv.includes("--json");
if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("Umbrel Android — Capability Report");
  console.log("==================================");
  console.log("Platform: " + report.platform);
  console.log("Architecture: " + report.host.architecture);
  console.log("Node.js: " + report.host.node);
  for (const [name, available] of Object.entries(report.capabilities)) {
    console.log("[" + (available ? "OK" : "--") + "] " + name + ": " + (available ? "available" : "not detected"));
  }
  console.log("\nA detecção não garante compatibilidade funcional. Consulte COMPATIBILITY.md.");
}
