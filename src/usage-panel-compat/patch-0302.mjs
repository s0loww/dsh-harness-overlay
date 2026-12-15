import { createHash } from 'node:crypto'

const sourceSha256 = '424eb29e5c7acba45dfc92b01b35337f4771ea10eace9afd5329a8de20ad2a67'

export function patchUsagePanel0302(source) {
  if (createHash('sha256').update(source).digest('hex') !== sourceSha256) {
    throw new Error('Dsh usage panel 0.2.3 source differs from the verified release')
  }
  const replacements = [
    ['var inject = ["timer", "connection"];',
      'var inject = ["timer", "connection", "sessionQuery", "sessionProjections", "sessionProjectionCache", "llm"];'],
    ['        const snap = await sq.readSession(id);\n        const projected = projCache.coldSnapshot(snap.session, snap.inheritedEventCount, snap.events);\n        const value = projected.values.usagePanel;',
      `        const observation = await sq.observeSession(id);
        let value, inheritedEventCount;
        try {
          value = observation.projections?.values.usagePanel;
          inheritedEventCount = observation.inheritedEventCount;
        } finally {
          observation[Symbol.dispose]();
        }`],
    ['        const inherited = Number(snap.inheritedEventCount) || 0;',
      '        const inherited = Number(inheritedEventCount) || 0;'],
  ]
  let patched = source.toString('utf8')
  for (const [before, after] of replacements) {
    if (patched.split(before).length !== 2) throw new Error('Dsh usage panel patch anchor changed')
    patched = patched.replace(before, after)
  }
  return patched
}
