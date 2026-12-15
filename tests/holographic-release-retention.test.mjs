import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {sha256, pathKind} from '../installer/fs-state.mjs'
import {promoteHolographicRelease} from '../scripts/promote-holographic-release.mjs'

async function put(path,data) {
  await mkdir(dirname(path),{recursive:true})
  await writeFile(path,data)
}

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'dsh-holographic-retention-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const candidateParent=join(root,'var','candidate'),locks=join(root,'releases')
  const names=['holographic-first','holographic-second','holographic-third','holographic-fourth']
  for(const [index,name] of names.entries()){
    const hostVersion='0.3.'+index,base=join(candidateParent,name),binary=Buffer.from('fixture '+name)
    const files={'DeepSeek Harness.exe':{bytes:binary.length,sha256:sha256(binary)}}
    const lock=JSON.stringify({schemaVersion:1,target:'official-desktop',product:'DeepSeek Harness',hostVersion,buildCommit:'fixture',platform:'win32-x64',profileLayout:'.dsh/profiles/desktop',files})
    await put(join(locks,hostVersion,'release.lock.json'),lock)
    await put(join(base,'candidate-manifest.json'),JSON.stringify({
      schemaVersion:1,source:{hostVersion,releaseLockSha256:sha256(lock)},
      candidate:{install:'install',dshHome:'home',electronUserData:'electron-user-data'},
    }))
    await put(join(base,'install/DeepSeek Harness.exe'),binary)
    await put(join(base,'home/profiles/desktop/cordis.patch.yml'),'- insert:\n    - id: airules-holographic-ui\n')
    await put(join(base,'home/profiles/desktop/node_modules/airules-holographic-ui/package.json'),'{"name":"airules-holographic-ui"}')
    await put(join(base,'electron-user-data/state'),'electron profile')
    await put(join(base,'fixture-projects/a/AGENTS.md'),'project')
  }
  const [first,second,third,fourth]=names
  const path=(name,relative)=>join(candidateParent,name,relative)
  const promote=(current,previous,verifyLaunch=async()=>{})=>promoteHolographicRelease(
    {candidateParent,current,previous,locks},{verifyLaunch,assertStopped:async()=>{}},
  )
  return {root,candidateParent,first,second,third,fourth,path,promote}
}

test('holographic retention rotates whole runtime copies and leaves referenced projects in place',async t=>{
  const f=await fixture(t)
  await f.promote(f.second,f.first)
  await assert.rejects(f.promote(f.third,f.second,async()=>{throw Error('STARTUP_FAILED')}),/STARTUP_FAILED/u)
  assert.equal(await pathKind(f.path(f.first,'install')),'directory')
  assert.match(await readFile(join(f.candidateParent,'Launch-Holographic-DSH.cmd'),'utf8'),/holographic-second/u)
  const promoted=await f.promote(f.third,f.second)
  assert.deepEqual(promoted.retention.pending,[])
  assert.equal(promoted.retention.removed.length,3)
  assert.equal(await pathKind(f.path(f.first,'home')),'missing')
  assert.equal(await readFile(f.path(f.first,'fixture-projects/a/AGENTS.md'),'utf8'),'project')
  assert.equal(await pathKind(f.path(f.second,'install')),'directory')
  assert.equal(await pathKind(f.path(f.third,'install')),'directory')
  assert.equal(await pathKind(f.path(f.fourth,'install')),'directory')
  assert.match(await readFile(join(f.candidateParent,'Launch-Holographic-Previous.cmd'),'utf8'),/holographic-second/u)
  assert.deepEqual((await f.promote(f.third,f.second)).retention.removed,[])
})

test('holographic retention preserves an older profile changed after verification and rejects an invalid rollback',async t=>{
  const f=await fixture(t)
  await f.promote(f.second,f.first)
  const sentinel=f.path(f.first,'home/sessions/new-chat')
  await put(sentinel,'changed profile')
  await put(f.path(f.second,'install/DeepSeek Harness.exe'),'broken rollback')
  await assert.rejects(f.promote(f.third,f.second),/BASELINE_HASH_MISMATCH/u)
  assert.equal(await pathKind(f.path(f.first,'install')),'directory')
  await put(f.path(f.second,'install/DeepSeek Harness.exe'),'fixture '+f.second)
  const result=await f.promote(f.third,f.second)
  assert.equal(result.retention.status,'deferred')
  assert.equal(await readFile(sentinel,'utf8'),'changed profile')
  assert.equal(await pathKind(f.path(f.first,'install')),'directory')
})

test('holographic retention refuses a link inside an old snapshot',async t=>{
  const f=await fixture(t)
  await f.promote(f.second,f.first)
  const outside=join(f.root,'outside')
  await put(join(outside,'project.txt'),'outside')
  await symlink(outside,f.path(f.first,'home/linked-project'),process.platform==='win32'?'junction':'dir')
  const result=await f.promote(f.third,f.second)
  assert.equal(result.retention.status,'deferred')
  assert.equal(await readFile(join(outside,'project.txt'),'utf8'),'outside')
})
