import { createHash } from 'node:crypto'
import { GROUPS, UNIFIED_PROVIDERS, PROVIDER_ALIASES, SECTION_META, visibleRows, groupSections, activeSection } from './navigation.mjs'

const hashes = {
  general: '7a231e01df7260e08aaa4cf7d91abad1f806e636eb56924786e7968deb398103',
  models: '8af5087ea0e12ea51361dc3835447dd8184ba452901b9801865f7e9d179a0ac6',
  account: 'a77d296eef1f7e9df3b40841f8b3b7e1cc15051f756307822888c5638c3d53a1',
}
const bridgeState = 'let airulesFace;const airulesListeners=new Set();const airulesBridge={getSnapshot:()=>airulesFace,subscribe:fn=>{airulesListeners.add(fn);return()=>airulesListeners.delete(fn)}};'
const publish = expression => `const face=${expression};airulesFace=face;for(const listener of airulesListeners)listener();`
const withdraw = 'if(airulesFace===face){airulesFace=undefined;for(const listener of airulesListeners)listener();}'
const petLayer = `
body:has([data-airules-settings-panel]) .dcp-floating { z-index: 0 !important; }
body:has([data-airules-settings-panel]) .dcp-floating * { pointer-events: none !important; }
body:has([data-airules-settings-panel]):not(:has(.ad-captain-settings)) .ad-captain-speech,
body:has([data-airules-settings-panel]) .ad-captain-speech:not(:has(aside)) { visibility: hidden; }
`

export function patchSettings0302(original, kind) {
  if (createHash('sha256').update(original).digest('hex') !== hashes[kind]) throw Error('SETTINGS_0302_SOURCE_CHANGED')
  let source = original
  const replace = (needle, next) => {
    if (source.split(needle).length !== 2) throw Error(`SETTINGS_0302_ANCHOR_CHANGED: ${kind} ${needle}`)
    source = source.replace(needle, () => next)
  }
  if (kind === 'general') {
    const start = 'function SettingsPanel({rows,renderSlot,renderFactorySlot,activeId,onSelect,onClose})'
    const declarations = `const GROUPS=${JSON.stringify(GROUPS)},UNIFIED_PROVIDERS=${JSON.stringify(UNIFIED_PROVIDERS)},PROVIDER_ALIASES=${JSON.stringify(PROVIDER_ALIASES)},SECTION_META=${JSON.stringify(SECTION_META)};`
    replace(start, `${declarations}\n${visibleRows}\n${groupSections}\n${activeSection}\n${start}`)
    replace('const active=rows.find(r=>r.id===wanted)?.id??rows[0]?.id;', 'const active=activeSection(rows,wanted);')
    replace('children:rows.map(row=>(0,react_jsx_runtime.jsxs)(`button`,',
      'children:groupSections(rows).map(group=>(0,react_jsx_runtime.jsxs)(`div`,{role:`group`,"aria-label":group.label,children:[(0,react_jsx_runtime.jsx)(`div`,{style:{fontSize:11,opacity:.65,padding:"16px 12px 5px",fontWeight:600},children:group.label}),...group.rows.map(row=>(0,react_jsx_runtime.jsxs)(`button`,')
    replace('children:row.label})]},row.id))})}),(0,react_jsx_runtime.jsxs)(`div`,{className:SettingsRoot_module_css_default.header,',
      'children:row.label})]},row.id))]},group.label))})}),(0,react_jsx_runtime.jsxs)(`div`,{className:SettingsRoot_module_css_default.header,')
    replace('className:SettingsRoot_module_css_default.panel,role:', 'className:SettingsRoot_module_css_default.panel,"data-airules-settings-panel":"",style:{width:"min(1120px, calc(100vw - 48px))",gridTemplateColumns:"minmax(170px, 22%) minmax(0, 1fr)"},role:')
    replace('className:SettingsRoot_module_css_default.overlay,role:`presentation`,children:[', `className:SettingsRoot_module_css_default.overlay,role:\`presentation\`,children:[(0,react_jsx_runtime.jsx)(\`style\`,{children:${JSON.stringify(petLayer)}}),`)
    replace('className:SettingsRoot_module_css_default.nav,', 'className:SettingsRoot_module_css_default.nav,style:{width:"100%",minWidth:0,overflow:"hidden"},')
    replace('className:SettingsRoot_module_css_default.navList,', 'className:SettingsRoot_module_css_default.navList,style:{overflowX:"hidden"},')
    replace('className:clsx(SettingsRoot_module_css_default.navCell,', 'style:{width:"100%",minWidth:0,boxSizing:"border-box"},className:clsx(SettingsRoot_module_css_default.navCell,')
    replace('className:SettingsRoot_module_css_default.navLabel,', 'className:SettingsRoot_module_css_default.navLabel,style:{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"},')
  } else {
    const entry = kind === 'models' ? 'function apply(ctx,config){' : 'function apply(ctx){'
    replace(entry, bridgeState + entry)
    if (kind === 'models') {
      replace('const deepSeekOnboardingInjected=()=>', `${publish('{...injected(),catalog:()=>ctx.remote.models.catalog()}')}ctx.effect(()=>()=>{${withdraw}});const deepSeekOnboardingInjected=()=>`)
      replace('exports.refreshIfLoaded=refreshIfLoaded;', 'exports.refreshIfLoaded=refreshIfLoaded;exports.airulesProviders={...airulesBridge,renderProviderEditor,targetOf,CustomProviderCard,protocolChoices:(namespace,schema)=>protocolChoices(namespace,PI_AI_PROFILE_PATH,schema),reasoningLevelChoices:(namespace,schema)=>reasoningLevelChoices(namespace,PI_AI_PROFILE_PATH,schema),removeProviderProfile,providerUsable};')
    } else {
      const access = 'ctx.remoteAccess.whenAccess(`account/watch`,()=>ctx.slots.inject(`settings.models.sign-in`,'
      replace(access, `ctx.remoteAccess.whenAccess(\`account/watch\`,()=>{${publish('operations')}return()=>{${withdraw}}});${access}`)
      replace('exports.apply=apply;', 'exports.airulesProvidersAccount={...airulesBridge,AccountSection};exports.apply=apply;')
    }
  }
  new Function(source)
  return source
}
