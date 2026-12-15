/** Read the latest checkpoint without starting or retaining an agent. */
export async function inspectColdSession0302(ctx, id, { signal, limit = 20000 } = {}) {
  const service = name => typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
  const query = service('sessionQuery')
  if (typeof query?.observeSession !== 'function') throw new Error('PROJECT_EXECUTOR_UNAVAILABLE')
  const info = await service('sessionPersistence')?.stat(id, { signal })
  if (info?.header?.id !== id || info.eventCount > limit || info.sizeBytes > 32 * 1024 * 1024) {
    throw new Error('PROJECT_EXECUTOR_UNAVAILABLE')
  }
  const observation = await query.observeSession(id, { signal, projectionMode: 'none' })
  try {
    signal?.throwIfAborted()
    const { header, data } = observation
    if (header?.id !== id || observation.cursor >= limit || !data?.getState) {
      throw new Error('PROJECT_EXECUTOR_UNAVAILABLE')
    }
    const mode = data.getState('sandboxMode')
    const preset = data.getState('agentPreset')
    if (!mode || mode.meta?.error || preset?.meta?.error || data.getState('workingDirectoryHost')?.value) {
      throw new Error('PROJECT_NATIVE_POLICY_REQUIRED')
    }
    const sandbox = service('sandboxPolicy')
    // The native resolver reads the same immutable directory projection as the sandbox.
    const policy = sandbox.resolve({ mode: mode.value ?? sandbox.defaultMode, session: {
      id, header, readonlyView: () => data,
    } })
    return {
      header,
      mode: mode.value,
      preset: preset?.value ?? header.agentPreset,
      policy,
    }
  } finally {
    observation[Symbol.dispose]()
  }
}
