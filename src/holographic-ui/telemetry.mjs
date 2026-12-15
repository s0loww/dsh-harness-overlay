// The stager embeds this factory as a standalone browser function.
export function createTelemetry(React, ctx, { separateSessionStatus = false } = {}) {
  const { useCallback, useEffect, useState, useSyncExternalStore } = React;
  const get = name => typeof ctx.get === 'function' ? ctx.get(name) : ctx[name];
  const uiSession = get('uiSession'), sessions = get('sessions'), connection = get('connection');
  const sessionStatus = separateSessionStatus ? get('uiSession.sessionStatus') : uiSession?.sessionStatus;
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const duration = value => Number.isFinite(value) && value >= 0 ? value : undefined;
  const identifier = value => typeof value === 'string' && /^[\w.-]{1,128}$/u.test(value) ? value : null;
  const taskIdentifier = value => typeof value === 'string' && /^[A-Za-z0-9][\w.:-]{0,127}$/u.test(value) ? value : null;
  const label = (value, max = 120) => {
    if (typeof value !== 'string') return null;
    const clean = value.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (/\b(?:bearer\s+\S+|(?:api[_ -]?key|password|secret|token)\s*[:=]|sk-[\w-]{12,}|https?:\/\/[^/\s]+@)/iu.test(clean)) return null;
    return clean.slice(0, max) || null;
  };
  const projectName = cwd => typeof cwd === 'string' ? label(cwd.split(/[\\/]/u).filter(Boolean).at(-1)) : null;
  const allowed = (value, values) => values.includes(value) ? value : 'unknown';
  const taskStates = ['pending', 'in-progress', 'done', 'blocked', 'cancelled'];
  const runStates = Object.freeze({ RUNNING: 'running', PASS: 'passed', FAIL: 'failed', BLOCKED: 'blocked', INTERRUPTED: 'interrupted', INDETERMINATE: 'indeterminate' });
  const checkStates = ['pending', 'running', 'passed', 'failed', 'blocked', 'skipped', 'interrupted', 'indeterminate'];

  function useSource(source) {
    // Several native faces are class instances whose methods use their receiver.
    const subscribe = useCallback(listener => source ? source.subscribe(listener) : () => {}, [source]);
    const snapshot = useCallback(() => source?.getSnapshot(), [source]);
    return useSyncExternalStore(subscribe, snapshot);
  }

  function usageMetrics(tokenUsage, sessionStats) {
    const keys = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
    const buckets = keys.map(key => integer(tokenUsage?.[key]));
    const total = buckets.every(value => value !== undefined) ? integer(buckets.reduce((sum, value) => sum + value, 0)) : undefined;
    return {
      // The native token meter initializes to zero even without a reported usage sample.
      tokens: total > 0 ? total : undefined,
      turns: integer(sessionStats?.turns), steps: integer(sessionStats?.steps),
      llmMs: duration(sessionStats?.llmMs), toolMs: duration(sessionStats?.toolMs),
    };
  }

  function projectAgents(catalog, list, statusMap, sessionId) {
    if (!Array.isArray(catalog)) return [];
    const agents = new Map();
    for (const row of catalog.slice(0, 200)) {
      const id = identifier(row?.id);
      if (!id || id === sessionId || agents.has(id)) continue;
      const summary = Object.hasOwn(list?.byId ?? {}, id) ? list.byId[id] : undefined;
      if (summary?.parentId && summary.parentId !== sessionId) continue;
      const running = statusMap?.get?.(id)?.running ?? summary?.running;
      agents.set(id, {
        id,
        title: label(row.label)?.replace(/^airules-role:(?=[a-z][a-z-]*$)/u, '') ?? label(summary?.displayTitle) ?? 'Субагент',
        status: running === true ? 'running' : running === false ? 'inactive' : 'unknown',
        mode: allowed(row.mode, ['one-shot', 'continuable', 'external']),
      });
    }
    return [...agents.values()];
  }

  function projectOpenSpec(body, sessionId) {
    if (body?.ok !== true || body.enabled !== true || body.available !== true || body.schema !== 'openspec-workspace/v1') return null;
    if (body.workflow?.sessionId !== undefined && body.workflow.sessionId !== sessionId) return null;
    const selectedId = typeof body.selectedChange === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/u.test(body.selectedChange) ? body.selectedChange : null;
    const change = selectedId && Array.isArray(body.changes) && body.changes.find(row => row?.id === selectedId && row.archived === false);
    if (!change) return null;
    const taskRows = new Map();
    for (const row of Array.isArray(change.taskItems) ? change.taskItems.slice(0, 200) : []) {
      const id = taskIdentifier(row?.id);
      if (id && !taskRows.has(id)) taskRows.set(id, { id, title: label(row.title) ?? `Задача ${id}`, status: allowed(row.status, taskStates) });
    }
    const total = integer(change.tasks?.total), done = integer(change.tasks?.done);
    const progress = total !== undefined && done !== undefined && done <= total ? { done, total } : null;
    const checks = [];
    const validation = change.validation;
    if (validation?.state === 'not-run') checks.push({ title: 'Валидация OpenSpec', status: 'pending' });
    else if (validation?.state === 'timeout') checks.push({ title: 'Валидация OpenSpec', status: 'interrupted' });
    else if (validation?.state === 'valid' && validation.valid === true) checks.push({ title: 'Валидация OpenSpec', status: 'passed' });
    else if (validation?.state === 'invalid' && validation.valid === false) checks.push({ title: 'Валидация OpenSpec', status: 'failed' });
    const gates = [];
    const workflow = change.workflow;
    if (record(workflow?.audit) && workflow.invalid !== true) {
      for (const [stage, title] of [['requirements', 'Согласование требований'], ['design', 'Согласование дизайна']]) {
        const entry = workflow.audit[stage];
        gates.push({ title, status: label(entry?.approvedAt) ? 'approved' : label(entry?.reviewedAt) ? 'reviewed' : 'pending' });
      }
    }
    const blocked = integer(change.tasks?.blocked) > 0 || [...taskRows.values()].some(row => row.status === 'blocked');
    if (blocked) gates.push({ title: 'Заблокированные задачи OpenSpec', status: 'blocked' });
    return { change: selectedId, tasks: [...taskRows.values()], progress, gates, checks, blocked, completed: change.status === 'complete' };
  }

  function projectRuns(body) {
    if (body?.ok !== true || !Array.isArray(body.runs)) return null;
    const values = new Map();
    for (const row of body.runs.slice(0, 100)) {
      const id = identifier(row?.runId);
      if (!id || values.has(id)) continue;
      values.set(id, {
        id, title: identifier(row.workflowId) ?? 'Проверка проекта',
        status: typeof row.verdict === 'string' && Object.hasOwn(runStates, row.verdict) ? runStates[row.verdict] : 'unknown',
        time: integer(row.startedAt),
        // Persisted recovery/lock state is a current blocker; an old FAIL is just history.
        blocked: row.retainedLocks === true || row.recoveryState === 'required',
      });
    }
    return [...values.values()].sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  }

  function projectRunChecks(body, runId) {
    const result = body?.result;
    if (body?.ok !== true || result?.runId !== runId || !Array.isArray(result.steps)) return [];
    const rows = new Map();
    for (const step of result.steps.slice(0, 24)) {
      const id = identifier(step?.id);
      if (id && !rows.has(id)) rows.set(id, { title: id, status: allowed(step.status, checkStates) });
    }
    return [...rows.values()];
  }

  function projectSnapshot({ sessionId, connected, session, list, statusMap, catalog, tokenUsage, sessionStats, http }) {
    const summary = sessionId && Object.hasOwn(list?.byId ?? {}, sessionId) ? list.byId[sessionId] : null;
    const available = connected && !!sessionId;
    const current = available ? statusMap?.get?.(sessionId) : null;
    const openSpec = available ? http?.openSpec : null;
    const runs = available ? http?.runs : null;
    const recoveryBlocked = runs?.some(row => row.blocked === true) ?? false;
    const running = available ? current?.running ?? session?.running : undefined;
    return {
      sessionId: sessionId ?? null, connected, running: typeof running === 'boolean' ? running : null,
      title: summary?.blank === true || summary?.displayTitle === 'default-workspace' ? 'Новая сессия' : label(summary?.displayTitle),
      project: projectName(summary?.cwd),
      pending: current?.pendingInteraction ? allowed(current.pendingInteraction.kind, ['approval', 'question', 'plan-review']) : null,
      unread: current?.completionUnread === true,
      agents: available ? projectAgents(catalog, list, statusMap, sessionId) : [],
      agentsAvailable: available && Array.isArray(catalog),
      usage: available ? usageMetrics(tokenUsage, sessionStats) : {},
      change: openSpec?.change ?? null, tasks: openSpec?.tasks ?? [], progress: openSpec?.progress ?? null,
      gates: [...(openSpec?.gates ?? []), ...(recoveryBlocked ? [{ title: 'Требуется восстановление после прогона', status: 'blocked' }] : [])],
      checks: [...(openSpec?.checks ?? []), ...(available ? http?.workflowChecks ?? [] : [])],
      runs: (runs ?? []).slice(0, 12).map(({ id, title, status, time }) => ({ id, title, status, time })),
      runsAvailable: Array.isArray(runs),
      blocked: recoveryBlocked || openSpec?.blocked === true,
      completed: openSpec?.completed === true,
      refreshedAt: available ? http?.receivedAt ?? null : null,
    };
  }

  function operationFor(data) {
    if (!data.connected) return 'offline';
    if (data.blocked) return 'blocked';
    if (data.pending) return 'approval';
    if (data.running) return 'running';
    if (data.agents.some(agent => agent.status === 'running')) return 'delegated';
    if (data.unread || data.completed) return 'done';
    if (data.running === false && data.usage.turns > 0) return 'ready';
    return 'idle';
  }

  async function readJson(path, query, signal) {
    const response = await fetch(`${path}?${new URLSearchParams(query)}`, {
      method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { accept: 'application/json' }, signal,
    });
    const limit = 2 * 1024 * 1024;
    if (!response.ok || Number(response.headers.get('content-length')) > limit || !response.body) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, text = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) return null;
        text += decoder.decode(chunk.value, { stream: true });
      }
      const value = JSON.parse(text + decoder.decode());
      return record(value) ? value : null;
    } finally {
      if (bytes > limit) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  function useTelemetry(enabled) {
    const binding = useSource(uiSession?.current);
    const generation = useSource(connection?.generation);
    const generationId = integer(generation?.id);
    const statusMap = useSource(sessionStatus);
    const list = useSource(sessions?.list);
    const sessionId = binding?.key;
    const session = useSource(binding?.hooks?.session);
    const tokenUsage = useSource(binding?.keyedHooks?.projection?.('tokenUsage'));
    const sessionStats = useSource(binding?.keyedHooks?.projection?.('sessionStats'));
    const catalog = useSource(binding?.keyedHooks?.projection?.('subagentCatalog'));
    const connected = generationId !== undefined;
    const [http, setHttp] = useState(null);
    const [revision, setRevision] = useState(0);
    const refresh = useCallback(() => setRevision(value => value + 1), []);
    const running = sessionId ? statusMap?.get?.(sessionId)?.running ?? session?.running : undefined;

    useEffect(() => {
      if (!enabled || !connected || typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) return;
      const controller = new AbortController();
      const query = { sessionId };
      let alive = true;
      const owns = () => alive && uiSession.current.getSnapshot()?.key === sessionId && connection.generation.getSnapshot()?.id === generationId;
      // The subscription and request keys are native scalar ids. Cordis proxy
      // identities can change, while rendering a response must never refetch it.
      // Coalesce state changes before initiating any I/O and publish once.
      let timeout;
      const start = setTimeout(async () => {
        if (!owns()) return;
        timeout = setTimeout(() => controller.abort(),10000);
        const safeRead = (path,query) => readJson(path,query,controller.signal).catch(() => null);
        const [selected,history] = await Promise.all([
          safeRead('/onec/openspec',query),
          safeRead('/airules/workflows',{...query,action:'runs'}),
        ]);
        const openSpec = projectOpenSpec(selected,sessionId), runs = projectRuns(history);
        const latest = runs?.[0];
        const evidence = latest && owns() && !controller.signal.aborted
          ? await safeRead('/airules/workflows',{...query,action:'result',runId:latest.id})
          : null;
        clearTimeout(timeout);
        if (!owns()) return;
        setHttp({sessionId,generationId,revision,running,openSpec,runs,
          workflowChecks:latest ? projectRunChecks(evidence,latest.id) : [], receivedAt:openSpec || runs ? Date.now() : null});
      },200);
      const document = globalThis.document;
      document?.addEventListener('dsh-project-presets-changed', refresh);
      document?.addEventListener('dsh1c-quality-changed', refresh);
      return () => {
        alive = false;
        clearTimeout(start);
        clearTimeout(timeout);
        controller.abort();
        document?.removeEventListener('dsh-project-presets-changed', refresh);
        document?.removeEventListener('dsh1c-quality-changed', refresh);
      };
    }, [enabled, sessionId, generationId, connected, running, revision, refresh]);

    const owned = enabled && http?.sessionId === sessionId && http?.generationId === generationId && http?.revision === revision && http?.running === running ? http : null;
    return { ...projectSnapshot({ sessionId, connected, session, list, statusMap, catalog, tokenUsage, sessionStats, http: owned }), refresh };
  }

  return { useTelemetry, projectSnapshot, projectOpenSpec, projectRuns, projectRunChecks, operationFor };
}
