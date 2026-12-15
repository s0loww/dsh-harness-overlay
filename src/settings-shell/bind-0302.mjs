import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const packages = ['general', 'models', 'account']
export const PLUGIN_SETTINGS_PACKAGES = ['dsh-client-ui-settings-plugins', 'dsh-client-ui-settings-plugin-inventory']

/** Bind the audited client bundles to their own host rows. The 0.3 loader
 * resolves client assets relative to the row's actual host module. */
export function bindSettings0302(content, profileRoot, { includeInventory = false } = {}) {
  if (!isAbsolute(profileRoot)) throw Error('SETTINGS_PROFILE_PATH_REQUIRED')
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  let patched = content
  const replacementRows = []
  for (const kind of packages) {
    const pkg = `@deepseek-ai/dsh-client-ui-settings-${kind}`
    const url = pathToFileURL(join(profileRoot, 'node_modules', pkg, 'lib/index.js')).href
    const id = `ui-settings-${kind}`
    const matcher = new RegExp(`(^- id: ${id}\\r?\\n  name: [^\\r\\n]+)((?:\\r?\\n[ \\t]+[^\\r\\n]*)*)`, 'gm')
    const matches = [...patched.matchAll(matcher)]
    if (matches.length > 1) throw Error(`SETTINGS_ROW_DUPLICATE: ${id}`)
    let tail = ''
    if (matches.length === 1) {
      const [, header, originalTail] = matches[0]
      const current = header.split('  name: ').at(-1)
      if (![JSON.stringify(pkg), `'${pkg}'`, pkg].includes(current) || /^  disabled:/m.test(originalTail)) {
        throw Error(`SETTINGS_ROW_SOURCE_CHANGED: ${id}`)
      }
      tail = originalTail
      patched = patched.replace(matcher, (_, prefix, fields) => `${prefix}${eol}  disabled: true${fields}`)
    } else {
      patched += `${patched.endsWith('\n') ? '' : eol}- id: ${id}${eol}  name: ${JSON.stringify(pkg)}${eol}  disabled: true${eol}`
    }
    const config = tail.replace(/\r?\n([ \t]+)/g, `${eol}    $1`)
    replacementRows.push(`    - id: airules-${id}${eol}      name: ${JSON.stringify(url)}${config}`)
  }
  if (includeInventory) {
    for (const pkg of PLUGIN_SETTINGS_PACKAGES) {
      const url = pathToFileURL(join(profileRoot, 'node_modules', '@deepseek-ai', pkg, 'lib/index.js')).href
      replacementRows.push(`    - id: airules-${pkg}${eol}      name: ${JSON.stringify(url)}`)
    }
  }
  return `${patched.endsWith('\n') ? '' : eol}${patched}- insert:${eol}${replacementRows.join(eol)}${eol}`
}
