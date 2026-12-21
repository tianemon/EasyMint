import assert from 'node:assert/strict';
import test from 'node:test';
import { isProjectSessionRunning, ProjectSessionActivity } from '../src/core/project-session-activity.ts';

const row = (sessionId, running, runningEventSequence) => ({ sessionId, running, runningEventSequence });

function event(activity, projectId, sessionId, running, eventSequence, details = {}) {
  activity.receive({ channel: 'session:running-changed', eventSequence,
    data: { projectId, sessionId, running, ...details } }, { projectId, sessionId });
}

test('desktop initial list can report an already-running session; old hosts do not invent status', () => {
  const activity = new ProjectSessionActivity();
  assert.equal(isProjectSessionRunning(row('a', true, 40), activity.snapshot('p')), true);
  assert.equal(isProjectSessionRunning(row('b', false, 40), activity.snapshot('p')), false);
  assert.equal(isProjectSessionRunning(row('c'), activity.snapshot('p')), false);
});

test('events received before list mount and during refresh win only when newer than the list', () => {
  const activity = new ProjectSessionActivity();
  event(activity, 'p', 'a', true, 11);
  assert.equal(isProjectSessionRunning(row('a', false, 10), activity.snapshot('p')), true);
  event(activity, 'p', 'a', false, 14);
  event(activity, 'p', 'a', true, 12); // Replayed/late start may not restore the spinner.
  assert.equal(isProjectSessionRunning(row('a', true, 13), activity.snapshot('p')), false);
  assert.equal(isProjectSessionRunning(row('a', true, 15), activity.snapshot('p')), true);
});

test('status only notifies its own project and ignores malformed or mismatched events', () => {
  const activity = new ProjectSessionActivity();
  const updates = [];
  const offP = activity.subscribe('p', () => updates.push('p'));
  activity.subscribe('other', () => updates.push('other'));
  event(activity, 'p', 'a', true, 5);
  event(activity, 'other', 'a', false, 8);
  event(activity, 'p', 'a', false, 9, { sessionId: 'another' });
  event(activity, 'p', 'a', 'false', 10);
  assert.equal(isProjectSessionRunning(row('a'), activity.snapshot('p')), true);
  assert.equal(isProjectSessionRunning(row('a'), activity.snapshot('other')), false);
  assert.deepEqual(updates, ['p', 'other']);
  offP();
  activity.reset(); // Reconnect/new bridge sequence starts from scratch.
  event(activity, 'p', 'a', false, 1);
  assert.equal(isProjectSessionRunning(row('a'), activity.snapshot('p')), false);
  assert.deepEqual(updates, ['p', 'other', 'other']);
});
