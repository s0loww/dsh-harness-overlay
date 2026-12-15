import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

/** Dispatch through the selected native root and its normal approval and guard pipeline. */
export async function executeNativeTool(ctx, input) {
  if (!ctx?.tools || !input || typeof input.callId !== 'string' || typeof input.name !== 'string'
      || input.toolSet !== undefined) throw Error('NATIVE_NESTED_EXECUTION_REQUIRED')
  if (input.parent !== undefined && typeof input.parent !== 'symbol') throw Error('NATIVE_NESTED_PARENT_REQUIRED')
  const signal = input.signal ?? new AbortController().signal
  if (input.parent === undefined) {
    const batch = await ctx.tools.execute({
      calls: [{ id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments ?? {}) }],
      agent: input.agent,
      signal,
      toolStep: input.toolStep,
    })
    const row = batch.results?.[0]
    if (!row || row.callId !== input.callId) throw Error('NATIVE_SINGLE_BATCH_RESULT_INVALID')
    return row.result
  }
  const root = ctx.tools.selectRoot(input.agent)
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, scope, step) {
      if (ctx.tools.selectRoot(scope) !== root) return undefined
      const entry = ctx.tools.get(name, scope)
      return entry && (step?.declares(entry) ?? true) ? entry : undefined
    },
  })
  const prepared = await pipeline.prepare({ ...input, signal })
  const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  return pipeline.complete(prepared.exec, outcome)
}
