#!/usr/bin/env node
/**
 * Umbrel Android/Termux compatibility runtime (MVP).
 *
 * This is a small process supervisor, NOT Docker, an OCI runtime, systemd,
 * or a security boundary. It starts native Termux commands without a shell.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = process.env.UMBREL_ANDROID_HOME || path.join(os.homedir(), ".local", "share", "umbrel-android");
const CONFIG = path.join(ROOT, "services");
const STATE = path.join(ROOT, "state");
const LOGS = path.join(ROOT, "logs");

function ensureDirs() {
  for (const dir of [ROOT, CONFIG, STATE, LOGS]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}
function serviceFile(name) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name)) throw new Error("Nome de serviço inválido.");
  return path.join(CONFIG, name + ".json");
}
function readService(name) {
  const file = serviceFile(name);
  if (!fs.existsSync(file)) throw new Error(`Serviço "${name}" não encontrado em ${file}`);
  const spec = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!spec || typeof spec.command !== "string" || !spec.command.trim()) throw new Error("Campo command ausente.");
  if (spec.args !== undefined && (!Array.isArray(spec.args) || !spec.args.every(x => typeof x === "string"))) {
    throw new Error("args precisa ser uma lista de textos.");
  }
  if (spec.cwd !== undefined && (typeof spec.cwd !== "string" || !path.isAbsolute(spec.cwd))) {
    throw new Error("cwd precisa ser um caminho absoluto.");
  }
  return { command: spec.command, args: spec.args ?? [], cwd: spec.cwd ?? ROOT, env: spec.env ?? {} };
}
function stateFile(name) { return path.join(STATE, name + ".json"); }
function readState(name) {
  try { return JSON.parse(fs.readFileSync(stateFile(name), "utf8")); } catch { return null; }
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
function writeState(name, data) {
  const target = stateFile(name);
  const temp = target + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, target);
}
function names() {
  if (!fs.existsSync(CONFIG)) return [];
  return fs.readdirSync(CONFIG).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5)).sort();
}
async function start(name) {
  const spec = readService(name);
  const old = readState(name);
  if (old && alive(old.pid)) {
    console.log(`${name}: já está em execução (PID ${old.pid})`);
    return;
  }
  const log = path.join(LOGS, name + ".log");
  const fd = fs.openSync(log, "a", 0o600);
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    detached: true,
    shell: false,
    stdio: ["ignore", fd, fd]
  });
  fs.closeSync(fd);
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
  writeState(name, { pid: child.pid, command: spec.command, args: spec.args, startedAt: new Date().toISOString(), log });
  console.log(`${name}: iniciado (PID ${child.pid})`);
}
async function stop(name) {
  const state = readState(name);
  if (!state || !alive(state.pid)) {
    try { fs.unlinkSync(stateFile(name)); } catch {}
    console.log(`${name}: já está parado`);
    return;
  }
  process.kill(state.pid, "SIGTERM");
  for (let i = 0; i < 30 && alive(state.pid); i++) await delay(250);
  if (alive(state.pid)) {
    process.kill(state.pid, "SIGKILL");
    for (let i = 0; i < 8 && alive(state.pid); i++) await delay(250);
  }
  if (!alive(state.pid)) {
    try { fs.unlinkSync(stateFile(name)); } catch {}
    console.log(`${name}: parado`);
  } else {
    throw new Error(`${name}: processo ${state.pid} não confirmou encerramento`);
  }
}
function status() {
  const all = names();
  if (!all.length) { console.log("Nenhum serviço configurado."); return; }
  for (const name of all) {
    const s = readState(name);
    console.log(`${name}: ${s && alive(s.pid) ? "RUNNING (PID " + s.pid + ")" : "STOPPED"}`);
  }
}
function logs(name) {
  const file = path.join(LOGS, name + ".log");
  if (!fs.existsSync(file)) throw new Error("Ainda não há log para esse serviço.");
  process.stdout.write(fs.readFileSync(file, "utf8"));
}
function help() {
  console.log(`Umbrel Android Runtime — MVP (supervisor de processos Termux)
Uso:
  node runtime.mjs init
  node runtime.mjs status
  node runtime.mjs start <serviço>
  node runtime.mjs stop <serviço>
  node runtime.mjs restart <serviço>
  node runtime.mjs logs <serviço>
  node runtime.mjs list

Configuração: ${CONFIG}/<serviço>.json
Dados:        ${ROOT}
Aviso: não é Docker nem fornece isolamento de containers.`);
}
async function main() {
  ensureDirs();
  const [action, name] = process.argv.slice(2);
  if (!action || action === "help" || action === "--help") return help();
  if (action === "init") return console.log("Runtime inicializado em " + ROOT);
  if (action === "list") return names().length ? names().forEach(n => console.log(n)) : console.log("Nenhum serviço configurado.");
  if (action === "status") return status();
  if (["start", "stop", "restart", "logs"].includes(action) && !name) throw new Error("Informe o nome do serviço.");
  if (action === "start") return start(name);
  if (action === "stop") return stop(name);
  if (action === "restart") { await stop(name); return start(name); }
  if (action === "logs") return logs(name);
  throw new Error("Comando desconhecido. Use --help.");
}
main().catch(error => { console.error("Erro:", error.message); process.exitCode = 1; });
