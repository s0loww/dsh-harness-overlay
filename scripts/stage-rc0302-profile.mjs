import {cp, mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {absolute, guard, safeRelative} from '../src/deployment-bundle/lib/fs.mjs'
import {canonical, pathKind, sameState, sha256, targetState} from '../installer/fs-state.mjs'
import {verifyReceiptIntegrity} from '../installer/receipt.mjs'
import {bindSettings0302, PLUGIN_SETTINGS_PACKAGES} from '../src/settings-shell/bind-0302.mjs'
import {patchSettings0302} from '../src/settings-shell/patch-0302.mjs'
import {patchFileOperations0302, patchLocalFs0302, patchSandboxFs0302} from '../src/native-fs-compat/patch-0302.mjs'
import {patchUsagePanel0302} from '../src/usage-panel-compat/patch-0302.mjs'
import {adaptOverlayPackages0302, replaceOnce} from './rc0302-package-compat.mjs'
import {createPrivateHostDirectory} from './upgrade-official-host.mjs'

const REPO=resolve(fileURLToPath(new URL('..',import.meta.url)))
const HOST='0.3.0-rc.2', BEFORE='0.2.2-rc.1'
const CACHE=join(REPO,'upstream/dsh-host-0.3.0-rc.2')
export const RC0302_PROFILE_STAGING=join(REPO,'var/host-profile-staging')
const ACP='@zaimokuza/dsh-acp-adapter'
const ADDONS=['@michengai/dsh-btw','@michengai/dsh-codex-pet','dsh-rewind-plugin','dshmarket','dsh-usage-panel']
const SETTINGS=['general','models','account'].map(kind=>[kind,'@deepseek-ai/dsh-client-ui-settings-'+kind])
const NATIVE_RUNTIME=['@deepseek-ai/cosmokit','@deepseek-ai/schemastery','@deepseek-ai/dsh-storage-domain']
const inventoryNames=PLUGIN_SETTINGS_PACKAGES.map(name=>'@deepseek-ai/'+name)
const packageName=/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u
const readJson=async path=>JSON.parse(await readFile(path,'utf8'))
const moduleAt=(root,name)=>safeRelative(root,name)
const fail=label=>{throw Error(label)}

async function copyPinned(source,target,digest) {
  await guard(source,{allowMissing:false})
  const state=await targetState(source)
  if(state.type!=='directory'||digest&&state.digest!==digest)fail('HOST_0302_INPUT_DIGEST: '+basename(source))
  await mkdir(dirname(target),{recursive:true})
  await cp(source,target,{recursive:true,force:false,errorOnExist:true})
  if(!sameState(await targetState(target),state))fail('HOST_0302_COPIED_DIGEST: '+basename(target))
}

async function verifyNpm(input,key,digests) {
  const root=absolute(input),lock=await readJson(join(CACHE,key,'package-lock.json'))
  await guard(root,{allowMissing:false})
  const entries=new Map()
  for(const [path,digest] of Object.entries(digests)){
    const source=safeRelative(root,path)
    await guard(source,{allowMissing:false})
    const manifest=await readJson(join(source,'package.json'))
    if(manifest.version!==lock.packages[path]?.version||!packageName.test(manifest.name))fail('HOST_0302_NPM_IDENTITY')
    entries.set(manifest.name,{source,digest,dependencies:Object.keys(manifest.dependencies??{})})
  }
  return entries
}

async function addon(name,entries,target) {
  const record=entries.get(name)
  if(!record)fail('HOST_0302_ADDON_SOURCE: '+name)
  await copyPinned(record.source,target,record.digest)
  if(name==='dsh-usage-panel'){
    const path=join(target,'lib/index.js')
    await writeFile(path,patchUsagePanel0302(await readFile(path,'utf8')))
    return
  }
  const installed=new Set()
  async function dependency(name) {
    if(installed.has(name))return
    installed.add(name)
    const record=entries.get(name)
    if(!record)fail('HOST_0302_ADDON_DEPENDENCY: '+name)
    await copyPinned(record.source,moduleAt(join(target,'node_modules'),name),record.digest)
    for(const nested of record.dependencies)await dependency(nested)
  }
  for(const name of record.dependencies)await dependency(name)
}

async function acp(entries,target) {
  const record=entries.get(ACP)
  if(!record)fail('HOST_0302_ACP_SOURCE')
  await copyPinned(record.source,target,record.digest)
  for(const [name,dependency] of entries){
    if(name===ACP)continue
    await copyPinned(dependency.source,moduleAt(join(target,'node_modules'),name),dependency.digest)
  }
  const registry=join(target,'lib/host/composition/installed-profile-registry.js')
  const original=await readFile(registry,'utf8'),anchor='const snapshot = structuredClone(config.agents.get());'
  await writeFile(registry,"import { resolveBundledAcpAgents } from 'airules-dsh-acp/outbound';\n"
    +replaceOnce(original,anchor,'const snapshot = resolveBundledAcpAgents(config.agents.get());','ACP validation'))
  const projector=await readFile(join(target,'lib/host/subagent/external-projector.js'),'utf8')
  if(!projector.includes("import { MessageId } from '@deepseek-ai/dsh-llm';"))fail('HOST_0302_ACP_PUBLIC_MESSAGE_ID')
}

async function rebindPeers(modules,names,native) {
  for(const name of names){
    if(name==='airules-dsh-rulepack'||name===ACP||name.startsWith('@')||ADDONS.includes(name))continue
    const path=join(moduleAt(modules,name),'package.json'),pkg=await readJson(path)
    let changed=false
    for(const [dependency,range] of Object.entries(pkg.peerDependencies??{})){
      if(!dependency.startsWith('@deepseek-ai/')||!range.includes(BEFORE))continue
      const peer=name==='airules-dsh-skill-evaluation'&&dependency==='@deepseek-ai/dsh-tool-executor-native'
        ?'@deepseek-ai/dsh-tool-registry-native':dependency
      const manifest=await readJson(join(moduleAt(native,peer),'package.json'))
      if(manifest.name!==peer||manifest.version!==HOST)fail('HOST_0302_PEER_BASELINE: '+peer)
      if(peer!==dependency)delete pkg.peerDependencies[dependency]
      pkg.peerDependencies[peer]=HOST
      changed=true
    }
    if(['dsh-composer-history','dsh-lsp-actions'].includes(name)&&pkg.engines?.dsh===BEFORE){
      pkg.engines.dsh=HOST
      changed=true
    }
    if(name==='airules-dsh-native-fs'){
      const local=await readJson(join(native,'@deepseek-ai/dsh-fs-local/package.json'))
      pkg.peerDependencies['@deepseek-ai/cordis']=local.peerDependencies['@deepseek-ai/cordis']
      pkg.dependencies['@deepseek-ai/dsh-fs-patch']=HOST
      pkg.dependencies['@deepseek-ai/schemastery']=local.dependencies['@deepseek-ai/schemastery']
      changed=true
    }
    if(changed)await writeFile(path,canonical(pkg))
  }
}

async function repairNativeFs(modules,native,locks) {
  const target=moduleAt(modules,'airules-dsh-native-fs'),dependencies=join(target,'node_modules')
  for(const name of ['@deepseek-ai/dsh-fs-patch','@deepseek-ai/schemastery','@deepseek-ai/cosmokit']){
    const folder=moduleAt(dependencies,name)
    // The full old tree was archived only in this private staging directory.
    await guard(folder,{allowMissing:false})
    await rename(folder,join(dirname(modules),'.old-fs-'+basename(name)))
    await copyPinned(moduleAt(native,name),folder,locks[name])
  }
  for(const [file,pkg,patch] of [
    ['index.js','dsh-fs-sandbox',patchSandboxFs0302],
    ['local.js','dsh-fs-local',patchLocalFs0302],
    ['file-operations.js','dsh-util-file-operations',patchFileOperations0302],
  ])await writeFile(join(target,'lib',file),patch(await readFile(join(native,'@deepseek-ai',pkg,'lib/index.js'),'utf8')))
}

/** Reproduce the accepted port in a new private directory. The source and live
 * profiles are used only for review and for binding the destination URLs. */
export async function stageRc0302Profile(options) {
  const source=absolute(options.sourceProfile),destination=absolute(options.output)
  const target=absolute(options.targetProfile),native=absolute(options.nativeModules),legacy=absolute(options.legacyModules)
  if(dirname(destination)!==RC0302_PROFILE_STAGING||await pathKind(destination)!=='missing')fail('HOST_0302_STAGE_SCOPE')
  for(const path of [source,native,legacy,options.previousReceipt,options.rulepack])await guard(absolute(path),{allowMissing:false})
  const previous=await readJson(options.previousReceipt),lock=await readJson(join(CACHE,'inputs.lock.json'))
  if(!verifyReceiptIntegrity(previous)||previous.status!=='applied'||previous.target?.hostVersion!==BEFORE||
     !Array.isArray(previous.packageNames)||!Array.isArray(previous.artifactPackageNames))fail('HOST_0302_PREVIOUS_OWNERSHIP')
  const oldModules=join(source,'node_modules'),names=new Set(previous.packageNames)
  if([...names].some(name=>!packageName.test(name)||name==='zod'||!previous.artifactPackageNames.includes(name)))fail('HOST_0302_OWNERSHIP_SCOPE')
  // The old release could record these packages as verified native no-ops.
  // This port replaces their bytes, so attest them as reviewed operations too.
  for(const name of NATIVE_RUNTIME)if(previous.artifactPackageNames.includes(name))names.add(name)
  for(const name of ADDONS)if(await pathKind(moduleAt(oldModules,name))==='directory')names.add(name)
  for(const name of [...SETTINGS.map(([,name])=>name),'airules-dsh-native-fs','airules-dsh-rulepack']){
    if(!names.has(name))fail('HOST_0302_REQUIRED_PACKAGE: '+name)
  }
  for(const [name,digest] of Object.entries(lock.native0302)){
    const input=moduleAt(native,name)
    await guard(input,{allowMissing:false})
    if((await targetState(input)).digest!==digest)fail('HOST_0302_NATIVE_DIGEST: '+name)
  }
  const acpEntries=names.has(ACP)?await verifyNpm(options.acp,'acp-next',lock.npm['acp-next']):null
  const extras=ADDONS.some(name=>names.has(name))?await verifyNpm(options.extras,'work-extras',lock.npm['work-extras']):null
  const pack=await readJson(join(options.rulepack,'manifest.json'))
  if(pack.package?.id!=='airules-dsh-rulepack'||pack.package.version!==lock.rulepack.version||
     pack.source?.revision!==lock.rulepack.revision||pack.source.dirty!==false||
     pack.mcp?.mode!=='logical-only')fail('HOST_0302_RULEPACK_IDENTITY')

  await mkdir(RC0302_PROFILE_STAGING,{recursive:true})
  await guard(RC0302_PROFILE_STAGING,{allowMissing:false})
  await createPrivateHostDirectory(destination)
  const profile=join(destination,'profile'),modules=join(profile,'node_modules'),states=[]
  const replacements=new Set([...SETTINGS.map(([,name])=>name),...NATIVE_RUNTIME])
  for(const name of names){
    const path=moduleAt(modules,name),old=moduleAt(oldModules,name)
    const before=await targetState(old)
    if(before.type!=='directory')fail('HOST_0302_BASE_PACKAGE: '+name)
    if(replacements.has(name))await copyPinned(moduleAt(native,name),path,lock.native0302[name])
    else if(name==='airules-dsh-rulepack')await copyPinned(options.rulepack,path,lock.rulepack.sha256)
    else if(name===ACP)await acp(acpEntries,path)
    else if(ADDONS.includes(name))await addon(name,extras,path)
    else await copyPinned(old,path,before.digest)
    states.push({name,before:before.digest})
  }
  for(const name of inventoryNames){
    const old=await targetState(moduleAt(oldModules,name))
    if(!['missing','directory'].includes(old.type))fail('HOST_0302_BASE_PACKAGE: '+name)
    await copyPinned(moduleAt(legacy,name),moduleAt(modules,name),lock.native022[name])
    const manifestPath=join(moduleAt(modules,name),'package.json')
    const pkg=await readJson(manifestPath),cordis=await readJson(join(native,'@deepseek-ai/cordis/package.json'))
    if(pkg.peerDependencies?.['@deepseek-ai/cordis']!=='~4.1.0'||cordis.name!=='@deepseek-ai/cordis'||cordis.version!=='4.2.0')fail('HOST_0302_INVENTORY_PEER')
    pkg.peerDependencies['@deepseek-ai/cordis']=cordis.version
    await writeFile(manifestPath,canonical(pkg))
    states.push({name,before:old.digest??null})
  }
  for(const [kind,name] of SETTINGS){
    const path=join(moduleAt(modules,name),'lib/client.js')
    await writeFile(path,patchSettings0302(await readFile(path,'utf8'),kind))
  }
  if(names.has('@deepseek-ai/dsh-storage-domain'))await copyPinned(join(native,'zod'),
    join(moduleAt(modules,'@deepseek-ai/dsh-storage-domain'),'node_modules/zod'),lock.native0302.zod)
  await rebindPeers(modules,names,native)
  await repairNativeFs(modules,native,lock.native0302)
  await adaptOverlayPackages0302(modules,names,join(REPO,'src'))

  const before=await readFile(join(source,'cordis.patch.yml'),'utf8')
  const eol=before.includes('\r\n')?'\r\n':'\n'
  const approval=names.has(ACP)?replaceOnce(before,'        toolApprovalDefault: ask',
    '        aiApproval: false'+eol+'        highRiskAction: ask','ACP approval'):before
  const after=bindSettings0302(approval,target,{includeInventory:true})
  await writeFile(join(profile,'cordis.patch.yml'),after,{flag:'wx'})
  for(const row of states)row.after=(await targetState(moduleAt(modules,row.name))).digest
  const manifest=join(destination,'profile-manifest.json')
  const bytes=canonical({hostVersion:HOST,profile,targetProfile:target,packages:states,patch:{before:sha256(before),after:sha256(after)}})
  await writeFile(manifest,bytes,{flag:'wx'})
  return {status:'ready',profile,manifest,manifestSha256:sha256(bytes),packages:states.length}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const paths={sourceProfile:'source-profile',targetProfile:'target-profile',nativeModules:'native-modules',legacyModules:'legacy-modules',
    previousReceipt:'previous-receipt',rulepack:'rulepack',acp:'acp',extras:'extras',output:'output'}
  const args=process.argv.slice(2),options={}
  for(let index=0;index<args.length;index+=2){
    const name=Object.keys(paths).find(key=>args[index]==='--'+paths[key])
    if(!name||!args[index+1]||options[name])fail('HOST_0302_STAGE_ARGUMENTS')
    options[name]=resolve(args[index+1])
  }
  console.log(JSON.stringify(await stageRc0302Profile(options)))
}
