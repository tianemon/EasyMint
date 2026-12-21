import assert from 'node:assert/strict';
import test from 'node:test';
import { formatUsageRow, optimizeProjectPrompt, parseAccountUsage, usageLabel } from '../src/core/project-extras.ts';

test('usage requires actual valid provider data and never shows zero for an unsupported provider', () => {
  const parsed = parseAccountUsage({
    ok: true, updatedAt: 40, rows: [
      {label:'quota', unit:'remainingPercent', value:'0', windowSeconds:3600*24*7},
      {label:'balance', unit:'money', value:'2.50', currency:'CNY'},
    ],
  });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.rows.map(row => [usageLabel(row), formatUsageRow(row)]), [
    ['7 天额度','剩余 0%'], ['账户余额','2.50 CNY'],
  ]);
  assert.deepEqual(parseAccountUsage({ok:false, reason:'unsupported'}), {ok:false, reason:'unsupported'});
  assert.deepEqual(parseAccountUsage({ok:true, rows:[{label:'balance', unit:'money', value:'NaN'}], updatedAt:40}),
    {ok:false, reason:'invalid'});
});

const scope = { projectId: 'test-project', sessionId: 'test-session' };
const data = { requestId: 'ea61303d-00e5-4b7b-a9e9-c181a6683719', prompt: '  完整原文\n  不截断\n', model: 'fake', thinkingLevel: 'high' };

test('optimize uses the current project/session/model and keeps the provider result intact', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const client = { command: async (...command) => { calls.push(command); return {text:'\n  改写后的正文\n'}; } };
  assert.equal(await optimizeProjectPrompt(client, scope, data, signal), '\n  改写后的正文\n');
  assert.deepEqual(calls, [['prompt.optimize', { ...scope, data }]]);
});

test('editing or changing scope cancels the exact request and discards a late reply', async () => {
  const ctrl = new AbortController();
  let reply;
  const calls = [];
  const client = {command: (...command) => {
    calls.push(command);
    return command[0] === 'prompt.optimize' ? new Promise(resolve => { reply = resolve; }) : Promise.resolve({ok:true});
  }};
  const pending = optimizeProjectPrompt(client, scope, data, ctrl.signal);
  ctrl.abort();
  reply({text:'旧草稿的优化'});
  assert.equal(await pending, undefined);
  assert.deepEqual(calls, [
    ['prompt.optimize', {...scope, data}],
    ['prompt.optimize.cancel', {...scope, data:{requestId:data.requestId}}],
  ]);
  await optimizeProjectPrompt(client, scope, data, ctrl.signal);
  assert.equal(calls.length, 2, 'an already-cancelled draft must cause no network command');
});
