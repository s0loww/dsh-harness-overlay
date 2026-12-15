import {cp, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

const admissionPackages = {
  'airules-dsh-acp': ['control.js'],
  'airules-dsh-additional-providers': ['control.js','plan-control.js'],
  'airules-dsh-agent-import': ['index.js'],
  'airules-dsh-captain-companion': ['index.js'],
  'airules-dsh-cursor-provider': ['control.js'],
  'airules-dsh-document-workbench': ['index.js'],
  'airules-dsh-general-tools': ['index.js'],
  'airules-dsh-git-maintenance': ['index.js'],
  'airules-dsh-live2d-companion': ['index.js'],
  'airules-dsh-mcp-manager': ['security.js'],
  'airules-dsh-memory-workspace': ['control.js','workspace.js'],
  'airules-dsh-mobile-access': ['control.js'],
  'airules-dsh-model-orchestration': ['control.js'],
  'airules-dsh-onec-panels': ['index.js','workbench.js'],
  'airules-dsh-onec-specialized': ['control.js'],
  'airules-dsh-project-settings': ['index.js'],
  'airules-dsh-provider-extensions': ['control.js'],
  'airules-dsh-runtime-utilities': ['host.js'],
  'airules-dsh-skills': ['index.js'],
  'airules-dsh-telegram': ['telegram-control.js'],
  'airules-dsh-workflows': ['control.js'],
  'airules-provider-limits-hud': ['index.js'],
  'dock-files': ['index.js'],
}

const coldSessions = [
  ['airules-dsh-agent-import','session.js','MODES','preset','SANDBOX_PROJECTION_REQUIRED',true],
  ['airules-dsh-workflows','session.js','MODES','preset','SANDBOX_PROJECTION_REQUIRED',true],
  ['airules-dsh-document-workbench','session.js','MODES','preset','SESSION_REQUIRED'],
  ['airules-dsh-general-tools','session.js','modes','restoredPreset','SESSION_REQUIRED'],
  ['airules-dsh-project-settings','session.js','MODES','preset','SANDBOX_PROJECTION_REQUIRED',true],
  ['airules-dsh-skills','index.js','MODES',null,'SESSION_REQUIRED'],
  ['airules-dsh-onec-panels','session.js','MODES','preset','SANDBOX_PROJECTION_REQUIRED',true],
]

export function replaceOnce(source,before,after,label) {
  if(source.split(before).length!==2)throw Error('HOST_0302_PATCH_ANCHOR: '+label)
  return source.replace(before,()=>after)
}

function injectAuthentication(source,name) {
  let injected=false
  const updated=source.replace(/((?:\binject\s*=|\.inject\??\.?(?:\(|\?\.\())\s*\[)([^\]]+)(\])/gu,(match,head,body,close)=>{
    const needsAuth=/(['"])connection\1/u.test(body)||name==='airules-dsh-telegram'&&/(['"])webServer\1/u.test(body)
    if(!needsAuth||body.includes('connection.authentication'))return match
    injected=true
    const quote=body.includes('"connection"')?'"':"'"
    return head+body.trimEnd()+', '+quote+'connection.authentication'+quote+close
  })
  if(!injected&&!updated.includes('connection.authentication'))throw Error('HOST_0302_AUTH_SCOPE: '+name)
  return updated
}

export async function adaptOverlayPackages0302(modules,names,sourceRoot) {
  const copy=(name,relative,source)=>cp(join(sourceRoot,source),join(modules,name,relative))
  const edit=async(path,fn)=>writeFile(path,fn(await readFile(path,'utf8')))
  const useAdmission=async(name,lib,file,convert=source=>source)=>{
    await edit(join(lib,file),source=>{
      source=convert(source)
      const calls=/(?<![\w.])(ctx\.connection|connection)\??\.requestRejection\((req|request)\)/gu
      if(![...source.matchAll(calls)].length)throw Error('HOST_0302_ADMISSION_ANCHOR: '+name+'/'+file)
      return "import { nativeRequestRejection } from './native-admission.js';\n"+source.replace(calls,'nativeRequestRejection($1, $2)')
    })
  }
  const sessionHelper='project-context/lib/native-session.js'
  const admissionHelper=join(sourceRoot,'project-context/lib/native-admission.js')
  if(names.has('airules-dsh-project-context')){
    const name='airules-dsh-project-context',lib=join(modules,name,'lib')
    await copy(name,'lib/core.js','project-context/lib/core.js')
    await copy(name,'lib/native-session.js',sessionHelper)
    await useAdmission(name,lib,'core.js')
    await useAdmission(name,lib,'index.js',source=>replaceOnce(source,
      "'webServer', 'connection', 'dshHomePath'","'webServer', 'connection', 'connection.authentication', 'dshHomePath'",name))
    await cp(admissionHelper,join(lib,'native-admission.js'))
  }
  if(names.has('dsh-openspec-workflow')){
    const name='dsh-openspec-workflow',lib=join(modules,name,'lib')
    await useAdmission(name,lib,'openspec-workspace.js',source=>replaceOnce(source,
      "ctx.inject(['webServer'], (webCtx)","ctx.inject(['webServer', 'connection', 'connection.authentication'], (webCtx)",name))
    await cp(admissionHelper,join(lib,'native-admission.js'))
  }
  for(const [name,files] of Object.entries(admissionPackages)){
    if(!names.has(name))continue
    const lib=join(modules,name,name==='airules-provider-limits-hud'?'':'lib')
    for(const file of files)await useAdmission(name,lib,file)
    await edit(join(lib,name==='airules-dsh-runtime-utilities'?'host.js':'index.js'),source=>injectAuthentication(source,name))
    await cp(admissionHelper,join(lib,'native-admission.js'))
  }
  for(const [name,file,modes,preset,error,braced] of coldSessions){
    if(!names.has(name))continue
    const anchor=(braced?'  } else {\n':'  else {\n')+'    const persistence'
    const prefix=anchor.slice(0,anchor.indexOf('else'))
    const replacement=prefix+"else if (typeof projections.restore !== 'function') {\n"
      +'    const restored = await inspectColdSession0302(ctx, id)\n'
      +`    if (restored.mode !== null && !${modes}.includes(restored.mode)) throw new Error('${error}')\n`
      +'    header = restored.header\n'+(preset?`    ${preset} = restored.preset\n`:'')
      +'    policy = restored.policy\n  } else {\n    const persistence'
    await edit(join(modules,name,'lib',file),source=>"import { inspectColdSession0302 } from './native-session.js';\n"
      +replaceOnce(source.replaceAll('\r\n','\n'),anchor,replacement,name))
    await copy(name,'lib/native-session.js',sessionHelper)
  }
  for(const name of ['airules-dsh-workflows','airules-dsh-onec-panels','airules-dsh-general-tools',
    'dsh-openspec-workflow','airules-dsh-document-workbench','airules-dsh-memory-workspace']){
    if(names.has(name))await copy(name,'lib/native-tools.js','native-tools-compat/rc0302.js')
  }
  for(const [name,file,source] of [
    ['airules-dsh-git-maintenance','lib/updater.js','git-maintenance/lib/updater.js'],
    ['airules-dsh-providers-settings','client.js','providers-settings/client.js'],
    ['airules-dsh-skill-evaluation','lib/native-factory.js','skill-evaluation/lib/native-factory.js'],
  ])if(names.has(name))await copy(name,file,source)
}
