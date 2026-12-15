import {readFile, unlink, writeFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {basename, dirname, join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {absolute, guard, json, pathKey, writeAtomic, writeJson} from '../src/deployment-bundle/lib/fs.mjs'
import {queryNativeDesktopProcesses} from '../installer/official-live/process-query.mjs'
import {assertDesktopStopped, matchingProcesses} from '../installer/official-live/process-guard.mjs'
import {verifyOfficialDesktop} from '../src/targets/official-desktop/target.mjs'
import {sha256, targetState} from '../installer/fs-state.mjs'
import {sealReceipt, verifyReceiptIntegrity} from '../installer/receipt.mjs'
import {pruneUpdateDirectories} from '../installer/update-retention.mjs'

const REPO=resolve(fileURLToPath(new URL('..',import.meta.url)))
const SUBTREES=['install','home','electron-user-data']
const NAME=/^holographic-[a-z0-9]+(?:-[a-z0-9]+)*$/u
const VERSION=/^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/u
const EXE='DeepSeek Harness.exe'
const fail=code=>{throw Error(code)}

function candidatePath(parent,name) {
  if(typeof name!=='string'||!NAME.test(name))fail('HOLOGRAPHIC_PROMOTION_NAME')
  return join(parent,name)
}

async function verifyCandidate(parent,name,locks) {
  const root=candidatePath(parent,name)
  await guard(root,{allowMissing:false})
  const manifest=await json(join(root,'candidate-manifest.json'))
  const version=manifest?.source?.hostVersion
  if(manifest?.schemaVersion!==1||!VERSION.test(version??'')||
     manifest.candidate?.install!=='install'||manifest.candidate?.dshHome!=='home'||
     manifest.candidate?.electronUserData!=='electron-user-data')fail('HOLOGRAPHIC_PROMOTION_MANIFEST')
  const releaseLockPath=join(locks,version,'release.lock.json')
  await guard(releaseLockPath,{allowMissing:false})
  if(sha256(await readFile(releaseLockPath))!==manifest.source.releaseLockSha256)fail('HOLOGRAPHIC_PROMOTION_BASELINE')
  await verifyOfficialDesktop({installRoot:join(root,'install'),releaseLockPath})
  const profile=join(root,'home/profiles/desktop')
  const plugin=await json(join(profile,'node_modules/airules-holographic-ui/package.json'))
  if(plugin?.name!=='airules-holographic-ui')fail('HOLOGRAPHIC_PROMOTION_PLUGIN')
  const cordis=join(profile,'cordis.patch.yml')
  await guard(cordis,{allowMissing:false})
  if(!/^\s*- id: airules-holographic-ui\s*$/mu.test(await readFile(cordis,'utf8')))fail('HOLOGRAPHIC_PROMOTION_PLUGIN')
  await guard(join(root,'electron-user-data'),{allowMissing:false})
  return root
}

async function snapshot(name,root) {
  const subtrees={}
  for(const key of SUBTREES){
    const path=join(root,key)
    await guard(path,{allowMissing:false})
    const state=await targetState(path)
    if(state.type!=='directory')fail('HOLOGRAPHIC_ROLLBACK_INCOMPLETE')
    subtrees[key]=state.digest
  }
  return {name,subtrees}
}

function launchScript(name) {
  return ['@echo off','setlocal',
    'set "ROOT=%~dp0'+name+'"',
    'set "DSH_HOME=%ROOT%\\home"','set "DSH_AGENTS_HOME=%ROOT%\\home-agents"',
    'set "DSH_TELEMETRY=off"','set "DSH_TELEMETRY_DISABLED=1"',
    'start "" /D "%ROOT%\\install" "%ROOT%\\install\\'+EXE+'" "--user-data-dir=%ROOT%\\electron-user-data"',''].join('\r\n')
}

async function observePreview(root) {
  const portFile=join(root,'electron-user-data','DevToolsActivePort')
  await guard(portFile,{allowMissing:false})
  const [port]=(await readFile(portFile,'utf8')).split(/\r?\n/u)
  if(!/^\d{1,5}$/u.test(port)||+port<1||+port>65535)return false
  const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500),redirect:'error'})
  const page=(await response.json()).find(row=>row.type==='page'&&row.url?.startsWith('dsh-app://app/'))
  const endpoint=page?.webSocketDebuggerUrl
  if(!endpoint||!endpoint.startsWith('ws://127.0.0.1:'+port+'/devtools/page/'))return false
  const socket=new WebSocket(endpoint)
  try{
    return await new Promise((accept,reject)=>{
      const timer=setTimeout(()=>reject(Error('HOLOGRAPHIC_STARTUP_TIMEOUT')),2000)
      const settle=value=>{clearTimeout(timer);accept(value)}
      socket.addEventListener('open',()=>socket.send(JSON.stringify({
        id:1,method:'Runtime.evaluate',params:{returnByValue:true,expression:
          'document.visibilityState==="visible" && Boolean(document.querySelector(".ah-native-toggle, .ah-surface") && document.querySelector("[data-composer-input]"))'}
      })),{once:true})
      socket.addEventListener('error',()=>settle(false),{once:true})
      socket.addEventListener('message',event=>{
        const reply=JSON.parse(event.data)
        if(reply.id===1)settle(reply.result?.result?.value===true)
      })
    })
  }finally{socket.close()}
}

async function verifyStartup(root) {
  if(process.platform!=='win32')fail('HOLOGRAPHIC_PROMOTION_WINDOWS')
  const install=join(root,'install'),executable=join(install,EXE),data=join(root,'electron-user-data')
  const running=async()=>matchingProcesses(await queryNativeDesktopProcesses(),executable).length>0
  if(!await running()){
    const child=spawn(executable,[`--user-data-dir=${data}`,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0'],{
      cwd:install,detached:true,windowsHide:true,stdio:'ignore',
      env:{...process.env,DSH_HOME:join(root,'home'),DSH_AGENTS_HOME:join(root,'home-agents'),DSH_TELEMETRY:'off',DSH_TELEMETRY_DISABLED:'1'},
    })
    await new Promise((accept,reject)=>{child.once('spawn',accept);child.once('error',reject)})
    child.unref()
  }
  const deadline=Date.now()+25000
  do{
    if(await running()&&await observePreview(root).catch(()=>false))return
    await delay(400)
  }while(Date.now()<deadline)
  fail('HOLOGRAPHIC_STARTUP_UNVERIFIED')
}

export async function promoteHolographicRelease({candidateParent,current,previous,register=false,locks=join(REPO,'upstream/official-desktop')},
    {verifyLaunch=verifyStartup,assertStopped=assertDesktopStopped}={}) {
  const parent=absolute(candidateParent)
  if(basename(parent)!=='candidate'||basename(dirname(parent))!=='var'||current===previous)fail('HOLOGRAPHIC_PROMOTION_SCOPE')
  await guard(parent,{allowMissing:false})
  const lock=join(parent,'.holographic-promotion.lock'),pointer=join(parent,'holographic-active.json')
  await writeFile(lock,String(process.pid),{flag:'wx',mode:0o600})
  try{
    const active=await json(pointer)
    if(active&&(!verifyReceiptIntegrity(active)||active.schemaVersion!==1||!NAME.test(active.current)||
      !NAME.test(active.rollback?.name)||!Array.isArray(active.retired)))fail('HOLOGRAPHIC_PROMOTION_STATE')
    if(register&&active)fail('HOLOGRAPHIC_ALREADY_REGISTERED')
    const retry=active?.current===current&&active.rollback.name===previous
    if(active&&!retry&&active.current!==previous)fail('HOLOGRAPHIC_PROMOTION_OUT_OF_ORDER')
    const [activeRoot,rollbackRoot]=await Promise.all([verifyCandidate(parent,current,locks),verifyCandidate(parent,previous,locks)])
    await assertStopped(join(rollbackRoot,'install'))
    const rollback=await snapshot(previous,rollbackRoot)
    if(register){
      if(!matchingProcesses(await queryNativeDesktopProcesses(),join(activeRoot,'install',EXE)).length)fail('HOLOGRAPHIC_REGISTRATION_NOT_RUNNING')
    }else await verifyLaunch(activeRoot)
    await assertStopped(join(rollbackRoot,'install'))

    const retired=[...(active?.retired??[])]
    if(active&&!retry)retired.push(active.rollback)
    await writeJson(pointer,sealReceipt({schemaVersion:1,current,rollback,retired}))
    await writeAtomic(join(parent,'Launch-Holographic-DSH.cmd'),Buffer.from(launchScript(current)))
    await writeAtomic(join(parent,'Launch-Holographic-Previous.cmd'),Buffer.from(launchScript(previous)))
    const entries=[],pending=[]
    for (const old of retired){
      const root=candidatePath(parent,old.name)
      if(old.name===current||old.name===previous)continue
      try{
        await assertStopped(join(root,'install'))
        const copies=[]
        for(const key of SUBTREES){
          const path=join(root,key)
          await guard(path)
          const state=await targetState(path)
          if(state.type==='missing')continue
          if(state.type!=='directory'||state.digest!==old.subtrees?.[key])fail('HOLOGRAPHIC_RETIRED_COPY_CHANGED')
          copies.push({path,parent:root,check:()=>assertStopped(join(root,'install'))})
        }
        entries.push(...copies)
      }catch(error){pending.push({path:root,code:error.code??error.message})}
    }
    const cleanup=await pruneUpdateDirectories(entries,[activeRoot,rollbackRoot])
    cleanup.pending.push(...pending)
    if(cleanup.pending.length)cleanup.status='deferred'
    const remaining=retired.filter(old=>cleanup.pending.some(row=>{
      const root=pathKey(candidatePath(parent,old.name)),path=pathKey(row.path)
      return root===path||dirname(path)===root
    }))
    await writeJson(pointer,sealReceipt({schemaVersion:1,current,rollback,retired:remaining}))
    return {status:register?'holographic-registered':'holographic-promoted',current,rollback:previous,retention:cleanup}
  }finally{await unlink(lock)}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [candidateParent,current,previous,mode,...extra]=process.argv.slice(2)
  if(!candidateParent||!current||!previous||extra.length||(mode&&mode!=='--register-existing'))fail('Usage: promote-holographic-release.mjs CANDIDATE_PARENT CURRENT PREVIOUS [--register-existing]')
  console.log(JSON.stringify(await promoteHolographicRelease({candidateParent:resolve(candidateParent),current,previous,register:mode==='--register-existing'})))
}
