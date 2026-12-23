import assert from 'node:assert/strict';
import test from 'node:test';
import { applyProjectModelChoice } from '../src/core/model-choice.ts';
import { readProjectSnapshot, sendProjectInput } from '../src/core/project-send.ts';

const input = {
  projectId: 'project', text: '\n  # Keep leading whitespace\n\n    exact code  \n',
  attachments: [{ id: 'preview', name: 'fixture.txt', kind: 'doc', mimeType: 'text/plain', data: 'ZmFrZQ==', previewUrl: 'only-local' }],
  permission: 'standard', thinking: 'high', model: 'mock',
};

test('project transport uses the native send/steer commands without rewriting multiline input or sending preview state', async () => {
  const commands = [];
  const client = { command: async (...args) => { commands.push(args); return {sessionId: 'created'}; } };
  assert.equal(await sendProjectInput(client, { ...input, running: false }), 'created');
  assert.equal(await sendProjectInput(client, { ...input, running: true, sessionId: 'current' }), 'current');
  assert.deepEqual(commands, [
    ['session.send', {projectId: 'project', sessionId: undefined, data: {
      text: input.text, attachments: [{
        name: 'fixture.txt', kind: 'doc', mimeType: 'text/plain', data: 'ZmFrZQ==',
      }], permissionMode: 'standard', thinkingLevel: 'high', model: 'mock',
    }}],
    ['session.steer', {projectId: 'project', sessionId: 'current', data: {
      text: input.text, attachments: [{name: 'fixture.txt', kind: 'doc', mimeType: 'text/plain', data: 'ZmFrZQ=='}],
    }}],
  ]);
});

test('lost send acknowledgment does not dispatch a second command, reconnect reads only the current conversation', async () => {
  const commands = [];
  let listener, unsubscribed = false;
  const snapshot = { status: 'idle', eventSequence: 2 };
  const client = {
    command: async (name, args) => {
      commands.push([name, args.sessionId]);
      if (name === 'session.send') throw new Error('socket dropped after write');
      listener({channel: 'agent:stream', eventSequence: 3, data: {type: 'turn_end'}}, {sessionId: 'still-open'});
      listener({channel: 'agent:stream', eventSequence: 4, data: {type: 'message'}}, {sessionId: 'unrelated'});
      return snapshot;
    },
    onEvent: (fn) => { listener = fn; return () => {unsubscribed = true;}; },
  };
  await assert.rejects(sendProjectInput(client, { ...input, running: false, sessionId: 'still-open' }), /socket dropped/);
  assert.deepEqual(await readProjectSnapshot(client, 'project', 'still-open'), {
    snapshot, events: [{type: 'turn_end', eventSequence: 3}],
  });
  assert.deepEqual(commands, [['session.send', 'still-open'], ['session.snapshot', 'still-open']]);
  assert.ok(unsubscribed);
});

test('model selection sets thinking only after the host accepts the selected model', async () => {
  const calls = [];
  await applyProjectModelChoice({current:'old', model:'new', thinking:'high'}, {
    model: async () => { await Promise.resolve(); calls.push('model accepted'); },
    thinking: async () => { calls.push('thinking accepted'); },
  });
  assert.deepEqual(calls, ['model accepted','thinking accepted']);
  await assert.rejects(applyProjectModelChoice({current:'old', model:'new', thinking:'high'}, {
    model: async () => { throw new Error('model rejected'); },
    thinking: async () => { assert.fail('must not apply a level to the old model'); },
  }), /model rejected/);
});

test('resuming a phone conversation never replaces the desktop provider default with a stale model', async () => {
  const commands = [];
  const client = {command: async (name, args) => { commands.push({name, args}); return {sessionId: 'existing'}; }};
  await sendProjectInput(client, {...input, running:false, sessionId:'existing', model:'stale'});
  assert.equal(commands[0].name, 'session.send');
  assert.equal('model' in commands[0].args.data, false);
  assert.equal(commands[0].args.data.thinkingLevel, input.thinking);
});
