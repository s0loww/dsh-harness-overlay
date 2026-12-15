import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTelemetry } from '../src/holographic-ui/telemetry.mjs';
import { buildHolographicPackage } from '../scripts/install-holographic-candidate.mjs';

const telemetry = createTelemetry({}, {});

test('both pinned Desktop releases can build the holographic package from repository sources', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-holographic-package-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const statusPackage = '@deepseek-ai/dsh-client-ui-session-status';
  for (const [version, separateStatus] of [['0.2.2-rc.1', false], ['0.3.0-rc.2', true]]) {
    const destination = join(root, version);
    const staged = await buildHolographicPackage(destination, version);
    assert.deepEqual(Object.keys(staged.files), ['client.js', 'index.js', 'package.json']);
    const metadata = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8'));
    assert.equal(metadata.dsh.client.inject.includes(statusPackage), separateStatus);
    const client = await readFile(join(destination, 'client.js'), 'utf8');
    let registered;
    runInNewContext(client, {window:{__ModuleLoader__:{load(entry){registered = entry;}}}});
    assert.equal(registered?.id, 'airules-holographic-ui');
    assert.equal(typeof registered?.factory, 'function');
    assert.match(client, /data:image\/webp;base64,/u);
  }
});

test('only the current session projects status, direct delegates, and four native token buckets', () => {
  const snapshot = telemetry.projectSnapshot({
    sessionId: 'lead', connected: true,
    list: { byId: {
      lead: { displayTitle: 'Проверка', cwd: 'D:\\Projects\\Test Project' },
      child: { displayTitle: 'Тестировщик', parentId: 'lead', running: false },
      unrelated: { displayTitle: 'Чужой агент', parentId: 'other', running: true },
    } },
    statusMap: new Map([
      ['lead', { running: true, pendingInteraction: { kind: 'question', reason: 'hidden-data' } }],
      ['child', { running: true }],
      ['other', { running: false, pendingInteraction: { kind: 'approval' } }],
    ]),
    catalog: [{ id: 'child', mode: 'one-shot' }, { id: 'child', mode: 'one-shot' },
      { id: 'unrelated', mode: 'external' }, { id: 'terminated', label: 'Ревьюер', mode: 'continuable' }],
    tokenUsage: { uncachedInputTokens: 15, outputTokens: 9, cacheReadTokens: 2, cacheWriteTokens: 14 },
    sessionStats: { turns: 2, steps: 4, llmMs: 476, toolMs: 70, decodeTokens: 12 },
  });
  assert.equal(snapshot.project, 'Test Project');
  assert.equal(snapshot.pending, 'question');
  assert.equal(snapshot.running, true);
  assert.deepEqual(snapshot.agents, [{ id: 'child', title: 'Тестировщик', mode: 'one-shot', status: 'running' },
    { id: 'terminated', title: 'Ревьюер', mode: 'continuable', status: 'unknown' }]);
  assert.deepEqual(snapshot.usage, { tokens: 40, turns: 2, steps: 4, llmMs: 476, toolMs: 70 });
  assert.doesNotMatch(JSON.stringify(snapshot), /hidden-data|Чужой агент|Projects/u);
});

test('uses observed unknown/idle, not success, for absent/recovered runtime facts', () => {
  const common = { sessionId: 'lead', catalog: [{ id: 'child', mode: 'continuable' }],
    list: { byId: { child: { id: 'child', parentId: 'lead', running: false } } },
    statusMap: new Map([['lead', { running: true, pendingInteraction: { kind: 'approval' } }]]),
    tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    sessionStats: { turns: 0, steps: 0 }, http: { receivedAt: 2000, openSpec: { change: 'old' } },
  };
  const online = telemetry.projectSnapshot({ ...common, connected: true });
  assert.equal(online.agents[0].status, 'inactive');
  assert.equal(online.usage.tokens, undefined);
  assert.equal(online.usage.turns, 0);
  for (const snapshot of [telemetry.projectSnapshot({ ...common, connected: false }), telemetry.projectSnapshot({ ...common, connected: true, sessionId: null })]) {
    assert.equal(snapshot.running, null);
    assert.equal(snapshot.pending, null);
    assert.deepEqual(snapshot.agents, []);
    assert.deepEqual(snapshot.usage, {});
    assert.equal(snapshot.change, null);
    assert.equal(snapshot.refreshedAt, null);
  }
});

test('reads the delegated role from the catalog and keeps the orchestrator active between turns', () => {
  const input = {
    connected: true, sessionId: 'lead', session: { running: false },
    catalog: [{ id: 'child', mode: 'one-shot', label: 'airules-role:tester' }],
    list: { byId: { child: { parentId: 'lead', displayTitle: 'Первая строка отчёта' } } },
    sessionStats: { turns: 1 },
  };
  const running = telemetry.projectSnapshot({ ...input, statusMap: new Map([['child', { running: true }]]) });
  assert.equal(running.agents[0].title, 'tester');
  assert.equal(telemetry.operationFor(running), 'delegated');
  assert.equal(telemetry.operationFor({ ...running, pending: 'approval' }), 'approval');
  const ended = telemetry.projectSnapshot({ ...input, statusMap: new Map([['child', { running: false }]]) });
  assert.equal(ended.agents[0].title, 'tester');
  assert.equal(telemetry.operationFor(ended), 'ready');
});

test('OpenSpec adapter retains only the selected active change and confirmed records', () => {
  const source = { ok: true, enabled: true, available: true, schema: 'openspec-workspace/v1',
    csrfToken: 'do-not-render', projectRoot: 'D:/sensitive/source', selectedChange: 'verify-runs',
    workflow: { sessionId: 'lead' }, changes: [
      { id: 'distractor', archived: false, tasks: { done: 100, total: 100 } },
      { id: 'verify-runs', archived: false, status: 'in-progress', tasks: { done: 1, total: 205, blocked: 1 },
        taskItems: [{ id: 'a:1', title: 'Прогон', status: 'done', evidence: 'do-not-render' },
          { id: 'a:1', title: 'Дубль', status: 'pending' }, { id: 'b', title: 'token=do-not-render', status: 'blocked' }],
        workflow: { audit: { requirements: { approvedAt: '2026-11-27', approvedBy: 'do-not-render' }, design: { reviewedAt: '2026-11-27' } } },
        validation: { state: 'timeout', valid: false, output: 'do-not-render' },
      },
    ] };
  const status = telemetry.projectOpenSpec(source, 'lead');
  assert.deepEqual(status.progress, { done: 1, total: 205 });
  assert.equal(status.blocked, true);
  assert.deepEqual(status.tasks, [{ id: 'a:1', title: 'Прогон', status: 'done' }, { id: 'b', title: 'Задача b', status: 'blocked' }]);
  assert.deepEqual(status.gates.map(row => row.status), ['approved', 'reviewed', 'blocked']);
  assert.deepEqual(status.checks, [{ title: 'Валидация OpenSpec', status: 'interrupted' }]);
  assert.doesNotMatch(JSON.stringify(status), /do-not-render|sensitive/u);
  assert.equal(telemetry.projectOpenSpec(source, 'other'), null);
  assert.equal(telemetry.projectOpenSpec({ ...source, selectedChange: null }, 'lead'), null);
});

test('same-run evidence is read-only and old failures do not become current blockers', () => {
  const runs = telemetry.projectRuns({ ok: true, runs: [
    { runId: 'later', workflowId: 'lint', verdict: 'FAIL', startedAt: 115 },
    { runId: 'earlier', workflowId: 'setup', verdict: 'BLOCKED', startedAt: 100, retainedLocks: true },
  ] });
  assert.deepEqual(runs, [
    { id: 'later', title: 'lint', status: 'failed', time: 115, blocked: false },
    { id: 'earlier', title: 'setup', status: 'blocked', time: 100, blocked: true },
  ]);
  const result = { ok: true, result: { runId: 'later', steps: [{ id: 'check', status: 'passed', evidence: { secret: 'do not use' } }] } };
  assert.deepEqual(telemetry.projectRunChecks(result, 'earlier'), []);
  assert.deepEqual(telemetry.projectRunChecks(result, 'later'), [{ title: 'check', status: 'passed' }]);
  const snapshot = telemetry.projectSnapshot({ sessionId: 'lead', connected: true, http: { runs, workflowChecks: telemetry.projectRunChecks(result, 'later') } });
  assert.equal(snapshot.blocked, true);
  assert.equal(snapshot.runs[0].blocked, undefined);
  assert.equal(snapshot.gates.length, 1);
});

test('factory is standalone for the native web client bundle', () => {
  const embedded = runInNewContext(`(${createTelemetry.toString()})({}, {})`);
  assert.equal(typeof embedded.useTelemetry, 'function');
  assert.equal(embedded.projectRuns({ ok: true, runs: [] }).length, 0);
});
