#!/usr/bin/env node
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {open, mkdir, readFile, writeFile, unlink, readdir, access} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import {randomBytes} from 'node:crypto'
import {isPidEntry, formatPidFile} from './runtime/process-utils.mjs'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..')
const SCRIPT = path.join(ROOT, 'platforms/android-termux/ui-dev.sh')
const STATE = path.join(os.homedir(), '.local/state/umbrel-mobile')
const MOBY_ROOT = process.env.MOBY_ROOT || path.join(os.homedir(),'moby-for-umbrel-on-android')
const ENGINE_ROOT = process.env.UMBREL_ENGINE_DATA_DIR || path.join(os.homedir(),'.local/share/termux-engine')
const ENGINE_BIN = path.join(MOBY_ROOT,'dist/termux-engine')
const ENGINE_PIDFILE = path.join(ENGINE_ROOT,'engine.pid')
const LOG = path.join(STATE, 'umbrel.log')
const PIDFILE = path.join(STATE, 'supervisor.json')
const UPDATE_STATUS = path.join(STATE, 'update-status.json')
const API_PORT = Number(process.env.UMBREL_API_PORT || 3001)
const UI_PORT = Number(process.env.UMBREL_UI_PORT || 3000)
let child
let stopping = false
let mdns
let httpProxyActive = false
let httpProxy
let updateRunning = false
const controlToken = randomBytes(32).toString('hex')

function line(text='') { process.stdout.write(text + '\n') }
function getLanAddresses() {
  const out = []
  for (const entries of Object.values(os.networkInterfaces())) for (const item of entries || []) {
    if (item.family === 'IPv4' && !item.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)) out.push(item.address)
  }
  return [...new Set(out)]
}

async function startHttpProxy() {
  if (httpProxyActive) return true
  const server=http.createServer((req,res)=>{
    const upstream=http.request({
      hostname:'127.0.0.1',port:UI_PORT,path:req.url,method:req.method,
      headers:{...req.headers,host:'127.0.0.1:'+UI_PORT},
    },response=>{
      res.writeHead(response.statusCode||502,response.statusMessage,response.headers)
      response.pipe(res)
    })
    upstream.on('error',error=>{
      if(!res.headersSent) res.writeHead(502,{'content-type':'text/plain; charset=utf-8'})
      res.end('Umbrel Mobile ainda está iniciando: '+error.message)
    })
    req.pipe(upstream)
  })
  server.on('upgrade',(req,socket,head)=>{
    const upstream=net.connect(UI_PORT,'127.0.0.1',()=>{
      const headers={...req.headers,host:'127.0.0.1:'+UI_PORT}
      const lines=[req.method+' '+req.url+' HTTP/'+req.httpVersion,...Object.entries(headers).map(([key,value])=>key+': '+value),'','']
      upstream.write(lines.join('\r\n'))
      if(head?.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error',()=>socket.destroy())
    socket.on('error',()=>upstream.destroy())
  })
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(80,'0.0.0.0',()=>{
      server.removeListener('error',reject)
      resolve()
    })
  })
  httpProxy=server
  httpProxyActive=true
  line('[rede] Proxy HTTP ativo na porta 80: umbrel.local sem porta.')
  return true
}

async function startMdns() {
  if (mdns) return
  const socket = dgram.createSocket({type:'udp4', reuseAddr:true})
  socket.on('error', e => line('[rede] mDNS indisponível: ' + e.message))
  socket.on('message', (msg, remote) => {
    try {
      if (msg.length < 17) return
      const qd = msg.readUInt16BE(4)
      let offset = 12
      for (let i=0; i<qd; i++) {
        const labels=[]
        while (offset < msg.length) {
          const len=msg[offset++]
          if (len===0) break
          if ((len & 0xc0)!==0 || offset+len>msg.length) return
          labels.push(msg.toString('ascii',offset,offset+len)); offset+=len
        }
        if (offset+4>msg.length) return
        const type=msg.readUInt16BE(offset); offset+=4
        if (labels.join('.').toLowerCase()!=='umbrel.local' || (type!==1 && type!==255)) continue
        const ip=getLanAddresses()[0]
        if (!ip) return
        const answerName=Buffer.from([6,117,109,98,114,101,108,5,108,111,99,97,108,0])
        const addr=Buffer.from(ip.split('.').map(Number))
        const answer=Buffer.concat([answerName,Buffer.from([0,1,0x80,1,0,0,0,120,0,4]),addr])
        const header=Buffer.alloc(12)
        header.writeUInt16BE(0,0); header.writeUInt16BE(0x8400,2); header.writeUInt16BE(0,4); header.writeUInt16BE(1,6)
        const packet=Buffer.concat([header,answer])
        if(remote.port===5353) socket.send(packet,5353,'224.0.0.251')
        else socket.send(packet,remote.port,remote.address)
      }
    } catch {}
  })
  await new Promise((resolve,reject)=>{ socket.once('error',reject); socket.bind(5353,'0.0.0.0',()=>{socket.removeListener('error',reject); resolve()}) })
  try { socket.addMembership('224.0.0.251'); socket.setMulticastTTL(255); mdns=socket; line('[rede] Anunciando umbrel.local via mDNS (melhor esforço).') }
  catch(e){ socket.close(); line('[rede] mDNS não permitido pelo Android: '+e.message) }
}
async function saveUpdateStatus(status) {
  await mkdir(STATE,{recursive:true})
  const persisted = status.running ? {...status,supervisorPid:process.pid} : status
  await writeFile(UPDATE_STATUS,JSON.stringify(persisted,null,2),{mode:0o600})
}
async function saveState() {
  await mkdir(STATE,{recursive:true})
  await writeFile(PIDFILE,JSON.stringify({pid:child?.pid||null,startedAt:new Date().toISOString(),log:LOG},null,2))
}
async function findEnginePid() {
  const entries=await readdir('/proc').catch(()=>[])
  for(const entry of entries) {
    if(!isPidEntry(entry)) continue
    const cmd=await readFile('/proc/'+entry+'/cmdline','utf8').catch(()=> '')
    if(cmd.includes(ENGINE_BIN) && cmd.includes(ENGINE_ROOT)) return Number(entry)
  }
  return null
}
async function enginePing() {
  try { const response=await fetch('http://127.0.0.1:2375/_ping',{signal:AbortSignal.timeout(700)}); return response.ok }
  catch { return false }
}
async function stopEngine() {
  const pid=await findEnginePid()
  if(!pid) {
    if(await enginePing()) throw new Error('Termux Engine respondeu, mas não consegui identificar com segurança o processo. Não vou arquivar os dados enquanto ele pode estar ativo.')
    try { await unlink(ENGINE_PIDFILE) } catch {}
    return
  }
  line('[engine] Pausando o Termux Engine para proteger o snapshot...')
  try { process.kill(pid,'SIGTERM') } catch {}
  for(let i=0;i<50;i++) {
    if(!(await findEnginePid())) break
    await new Promise(resolve=>setTimeout(resolve,100))
  }
  const stillRunning=await findEnginePid()
  if(stillRunning) {
    try { process.kill(stillRunning,'SIGKILL') } catch {}
    for(let i=0;i<20;i++) {
      if(!(await findEnginePid())) break
      await new Promise(resolve=>setTimeout(resolve,100))
    }
  }
  if(await findEnginePid()) throw new Error('Não foi possível parar o Termux Engine; backup/rollback/reset cancelado.')
  try { await unlink(ENGINE_PIDFILE) } catch {}
}
async function startEngine() {
  if(await findEnginePid()) {
    const pid=await findEnginePid()
    await mkdir(ENGINE_ROOT,{recursive:true})
    await writeFile(ENGINE_PIDFILE,formatPidFile(pid),{mode:0o600})
    return
  }
  if(await enginePing()) {
    line('[engine] Serviço já responde, mas não consegui identificar seu processo; não vou iniciar uma segunda instância.')
    return
  }
  try { await access(ENGINE_BIN) } catch { line('[engine] Binário não instalado; seguindo sem o motor.'); return }
  const proc=spawn(ENGINE_BIN,['--root',ENGINE_ROOT,'--listen','127.0.0.1:2375'],{detached:true,stdio:'ignore',env:process.env})
  const spawnError=await new Promise(resolve=>{proc.once('spawn',()=>resolve(null));proc.once('error',resolve)})
  if(spawnError) { line('[engine] Não foi possível iniciar o motor: '+spawnError.message); return }
  proc.unref()
  await mkdir(ENGINE_ROOT,{recursive:true})
  await writeFile(ENGINE_PIDFILE,formatPidFile(proc.pid),{mode:0o600})
  for(let i=0;i<50;i++) {
    if(await enginePing()) { line('[engine] Termux Engine ativo.'); return }
    if(proc.exitCode!==null) break
    await new Promise(resolve=>setTimeout(resolve,200))
  }
  try { process.kill(proc.pid,'SIGTERM') } catch {}
  try { await unlink(ENGINE_PIDFILE) } catch {}
  line('[engine] Motor indisponível; Umbrel seguirá sem ele.')
}

async function start() {
  await startEngine()
  if (child && child.exitCode===null) { line('[ok] Umbrel já está em execução.'); return }
  await mkdir(STATE,{recursive:true})
  const log=await open(LOG,'a')
  const header='\n===== Umbrel Mobile start '+new Date().toISOString()+' =====\n'
  await log.write(header)
  child=spawn('bash',[SCRIPT],{cwd:ROOT,detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,UMBREL_USE_REAL_BACKEND:'1',UMBREL_ANDROID_TERMUX:'1',UMBREL_MOBILE_CONTROL_TOKEN:controlToken}})
  const showOutput=(stream,isStderr=false)=>{
    stream.on('data',chunk=>{
      void log.write(chunk)
      const lines=chunk.toString().split(/\r?\n/)
      for(const textLine of lines){
        if(textLine && (isStderr || /\b(error|failed|exception|fatal|erro)\b/i.test(textLine))) line((isStderr?'[stderr] ':'[erro] ')+textLine)
      }
    })
  }
  showOutput(child.stdout)
  showOutput(child.stderr,true)
  child.on('close',()=>void log.close())
  child.on('exit',async(code,signal)=>{
    line(`[processo] Umbrel encerrou (código=${code}, sinal=${signal||'nenhum'}). Consulte: logs`)
    child=undefined
    try { await unlink(PIDFILE) } catch {}
  })
  await saveState()
  line('[ok] Inicialização solicitada.')
  await startHttpProxy().catch(e=>line('[rede] Não foi possível abrir a porta HTTP 80: '+e.message+'; o Android pode exigir root para portas abaixo de 1024.'))
  for(const ip of getLanAddresses()) line('  Rede local: http://'+ip+(httpProxyActive?'':':'+UI_PORT))
  line('  Neste aparelho: http://127.0.0.1:'+UI_PORT)
  line('  Nome local: http://umbrel.local'+(httpProxyActive?'':':'+UI_PORT)+' (se o mDNS for aceito pela rede/Android)')
  await startMdns().catch(e=>line('[rede] Não foi possível iniciar mDNS: '+e.message))
}
async function stop(silent=false) {
  const proc=child
  if (!proc || proc.exitCode!==null) { if(!silent) line('[ok] Umbrel não está em execução.'); return }
  const pid=proc.pid
  if(!silent) line('[...] Encerrando serviços do Umbrel...')
  try { process.kill(-pid,'SIGTERM') } catch { try{proc.kill('SIGTERM')}catch{} }
  await Promise.race([new Promise(resolve=>proc.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))])
  if(proc.exitCode===null) { try{process.kill(-pid,'SIGKILL')}catch{} }
  if(!silent) line('[ok] Solicitação de encerramento enviada.')
}
async function status() {
  let pid=child?.pid
  if (!pid || child.exitCode!==null) {
    try {
      const saved=JSON.parse(await readFile(PIDFILE,'utf8'))
      if (Number.isInteger(saved.pid) && saved.pid>0) {
        await access('/proc/'+saved.pid)
        pid=saved.pid
      }
    } catch {}
  }
  line(pid ? '[status] Processo supervisor registrado: PID '+pid+'.' : '[status] Supervisor não encontrado nesta sessão.')
  for (const [name,port] of [['Interface',UI_PORT],['API local',API_PORT]]) {
    try { const r=await fetch('http://127.0.0.1:'+port,{signal:AbortSignal.timeout(1200)}); line('  '+name+': HTTP '+r.status) }
    catch { line('  '+name+': aguardando/indisponível') }
  }
  try {
    const ping=await fetch('http://127.0.0.1:2375/_ping',{signal:AbortSignal.timeout(1200)})
    line('  Termux Engine: '+(ping.ok?'respondendo':'HTTP '+ping.status))
    const version=await fetch('http://127.0.0.1:2375/version',{signal:AbortSignal.timeout(2500)})
    line('  Docker na VM: HTTP '+version.status)
    if(!version.ok) line('    '+(await version.text()).slice(0,240))
  } catch(error) { line('  Docker na VM: indisponível ('+error.message+')') }
}
async function logs(arg) {
  const count=Math.max(10,Math.min(500,Number(arg)||60))
  try {
    const data=await readFile(LOG,'utf8')
    line(data.split('\n').slice(-count).join('\n'))
  } catch { line('[logs] Ainda não existe log. Inicie o Umbrel primeiro.') }
}

async function errors(arg) {
  const count=Math.max(10,Math.min(300,Number(arg)||60))
  try {
    const data=await readFile(LOG,'utf8')
    const matches=data.split('\n').filter(textLine=>/\b(error|failed|exception|fatal|erro)\b/i.test(textLine))
    line(matches.slice(-count).join('\n') || '[erros] Nenhum erro encontrado nos logs.')
  } catch { line('[erros] Ainda não existe log.') }
}

function runLocalScript(scriptName,args=[]) {
  return new Promise((resolve,reject)=>{
    const script=path.join(ROOT,'platforms/android-termux',scriptName)
    const proc=spawn('bash',[script,...args],{cwd:ROOT,stdio:'inherit',env:process.env})
    proc.once('error',reject)
    proc.once('exit',(code,signal)=>resolve(code??(signal?128:1)))
  })
}
async function createLocalBackup() {
  await stop(true)
  await stopEngine()
  try {
    const code=await runLocalScript('backup-mobile.sh')
    if(code!==0) throw new Error('Backup falhou (código '+code+').')
    line('[backup] Backup local verificado. Use "rollback" para restaurá-lo.')
  } finally { await startEngine(); await start() }
}
async function rollbackLocalBackup(backupPath) {
  await stop(true)
  await stopEngine()
  try {
    const args=backupPath?[backupPath]:[]
    const code=await runLocalScript('rollback-mobile-backup.sh',args)
    if(code!==0) throw new Error('Rollback falhou (código '+code+').')
    line('[rollback] Versão e dados restaurados do backup.')
  } finally { await startEngine(); await start() }
}
async function resetInstallation(token) {
  if(token!=='CONFIRMAR') {
    line('[reset] Para apagar a instalação atual e reinstalar, digite exatamente: reset CONFIRMAR')
    return
  }
  await stop(true)
  await stopEngine()
  const code=await runLocalScript('reset-mobile.sh')
  if(code!==0) {
    line('[reset] Reset não terminou. A instalação anterior foi preservada no arquivo de reset; tentando iniciar o que ainda estiver disponível.')
    await startEngine().catch(error=>line('[engine] '+error.message))
    await start().catch(error=>line('[start] '+error.message))
    return
  }
  line('[reset] Instalação limpa concluída. Iniciando Umbrel...')
  await startEngine()
  await start()
}

function help() {
  line('\nComandos disponíveis:')
  line('  status          Estado do Umbrel e das portas')
  line('  logs [n]        Últimas n linhas (padrão 60)')
  line('  erros [n]       Últimas mensagens de erro')
  line('  start           Iniciar Umbrel')
  line('  restart         Reiniciar Umbrel')
  line('  backup          Fazer backup local completo e verificado')
  line('  rollback [pasta] Restaurar o último backup (ou o indicado)')
  line('  reset CONFIRMAR  Fazer backup e reinstalar do zero')
  line('  stop / desligar Encerrar Umbrel')
  line('  help / ajuda    Mostrar comandos')
  line('  sair / exit     Encerrar o Umbrel e fechar o console')
  line('')
}

async function runMobileUpdate(umbrelSha,mobySha) {
  if(updateRunning) return
  updateRunning=true
  await saveUpdateStatus({running:true,progress:15,description:'Preparando atualização do Umbrel Mobile...',error:false})
  line('[atualização] Atualização solicitada pela interface web.')
  let errorMessage=false
  try {
    // Never launch the updater while the previous Umbrel process may still be
    // mutating files. If it cannot stop cleanly, abort and let finally restart.
    const previous=child
    const previousExit=previous ? new Promise(resolve=>previous.once('exit',resolve)) : Promise.resolve()
    await stop(true)
    if(previous && previous.exitCode===null) {
      await Promise.race([previousExit,new Promise(resolve=>setTimeout(resolve,10_000))])
      if(previous.exitCode===null) {
        try { process.kill(-previous.pid,'SIGKILL') } catch { try { previous.kill('SIGKILL') } catch {} }
        await Promise.race([previousExit,new Promise(resolve=>setTimeout(resolve,5_000))])
      }
      if(previous.exitCode===null) throw new Error('Umbrel não encerrou; atualização cancelada para evitar alterações concorrentes.')
    }
    await stopEngine()
    const log=await open(LOG,'a')
    let updater
    try {
      await log.write('\n===== Atualização iniciada '+new Date().toISOString()+' =====\n')
      updater=spawn('bash',[path.join(ROOT,'platforms/android-termux/update-mobile.sh')],{
        cwd:ROOT,detached:true,stdio:['ignore',log.fd,log.fd],env:{...process.env,UMBREL_EXPECTED_UMBREL_SHA:umbrelSha,UMBREL_EXPECTED_MOBY_SHA:mobySha}
      })
      await saveUpdateStatus({running:true,progress:20,description:'Executando atualização protegida por backup...',error:false,updaterPid:updater.pid})
      const code=await new Promise((resolve,reject)=>{
        let timedOut=false
        const timer=setTimeout(()=>{
          timedOut=true
          line('[atualização] Tempo limite de 20 minutos excedido; encerrando o atualizador com segurança.')
          try { process.kill(-updater.pid,'SIGTERM') } catch { try { updater.kill('SIGTERM') } catch {} }
          setTimeout(()=>{
            if(updater.exitCode===null) {
              try { process.kill(-updater.pid,'SIGKILL') } catch { try { updater.kill('SIGKILL') } catch {} }
            }
          },5_000).unref?.()
        },20*60*1000)
        updater.once('error',error=>{clearTimeout(timer);reject(error)})
        updater.once('exit',(code,signal)=>{
          clearTimeout(timer)
          resolve(timedOut ? 124 : (code ?? (signal ? 128 : 1)))
        })
      })
      if(code!==0) {
        errorMessage=code===124
          ? 'A atualização excedeu 20 minutos e foi interrompida. A recuperação automática será executada antes da próxima tentativa.'
          : 'A atualização falhou. A recuperação automática restaurará o código anterior; consulte os logs.'
        line('[atualização] Falhou (código '+code+').')
      } else {
        line('[atualização] Atualização validada e motor compilado.')
      }
    } finally {
      await log.close()
    }
  } catch(e) {
    errorMessage='Erro durante a atualização: '+(e?.message||String(e))
    line('[atualização] '+(e?.stack||e))
  } finally {
    await saveUpdateStatus(errorMessage
      ? {running:false,progress:0,description:'Falha na atualização; recuperação necessária',error:errorMessage}
      : {running:false,progress:100,description:'Atualização concluída',error:false})
    updateRunning=false
    // Restore the engine and Umbrel even after timeout or rollback.
    await startEngine()
    await start()
  }
}
let controlServer
if (process.argv.length <= 2) {
controlServer=http.createServer((req,res)=>{
  if(req.method!=='POST'||req.url!=='/update'){res.writeHead(404).end();return}
  if(req.headers.authorization!=='Bearer '+controlToken){res.writeHead(401).end();return}
  let body=''
  req.on('data',chunk=>{body+=chunk;if(body.length>4096){res.writeHead(413).end();req.destroy()}})
  req.on('end',()=>{
    try{
      const data=JSON.parse(body)
      if(!/^[a-f0-9]{40}$/.test(data.umbrelSha)||!/^[a-f0-9]{40}$/.test(data.mobySha)) throw new Error('Invalid commit SHA')
      if(updateRunning){res.writeHead(409,{'content-type':'application/json'}).end(JSON.stringify({error:'Update already running'}));return}
      res.writeHead(202,{'content-type':'application/json'}).end(JSON.stringify({accepted:true}))
      setTimeout(()=>void runMobileUpdate(data.umbrelSha,data.mobySha),700)
    }catch(e){res.writeHead(400).end('Bad request')}
  })
})
await new Promise((resolve,reject)=>{controlServer.once('error',reject);controlServer.listen(3020,'127.0.0.1',resolve)})
line('[controle] Canal local de atualização ativo em 127.0.0.1:3020.')
}

async function runCommand(input) {
  const [cmd,...args]=input.trim().split(/\s+/)
  switch((cmd||'').toLowerCase()){
    case '': return
    case 'status': case 'estado': return status()
    case 'logs': case 'log': return logs(args[0])
    case 'erros': case 'errors': return errors(args[0])
    case 'start': case 'iniciar': return start()
    case 'restart': case 'reiniciar': await stop(); return start()
    case 'backup': case 'backup-now': return createLocalBackup()
    case 'rollback': case 'restore': return rollbackLocalBackup(args.join(' ')||undefined)
    case 'reset': return resetInstallation(args[0])
    case 'stop': case 'desligar': return stop()
    case 'help': case 'ajuda': return help()
    case 'sair': case 'exit': case 'quit': await stop(); stopping=true; return
    default: line('[comando] Não reconhecido: '+cmd+'. Digite help.')
  }
}
if (process.argv.length > 2) {
  try { await runCommand(process.argv.slice(2).join(' ')) }
  catch (error) { line('[erro] '+(error?.stack||error)); process.exitCode=1 }
  process.exit(process.exitCode||0)
}
await start()
help()
const rl=createInterface({input:process.stdin,output:process.stdout,prompt:'umbrel> '})
rl.prompt()
for await (const input of rl) {
  try { await runCommand(input) } catch(e) { line('[erro] '+(e?.stack||e)) }
  if(stopping) { rl.close(); break }
  rl.prompt()
}
if(!stopping) await stop(true)
if(mdns) mdns.close()
if(httpProxy) httpProxy.close()
if(controlServer) controlServer.close()
