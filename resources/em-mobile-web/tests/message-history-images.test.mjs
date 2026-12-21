import assert from 'node:assert/strict';
import test from 'node:test';
import { eventProjectAttachments, readProcessImages, snapshotMessages, snapshotMessagesWithBuffer, upsertMessage } from '../src/core/messages.ts';
import { buildRows } from '../src/core/turns.ts';
import { describeProcessItem } from '../src/core/tools.ts';

const image = { type: 'image', mimeType: 'image/png', data: 'AQID' };
const text = (value) => [{ type: 'text', text: value }];
const tool = { type: 'tool_use', id: 'photo-reader', name: 'describe_image', input: {} };
const snapshot = (messages, options = {}) => ({
  messages, pendingAsks: [], bufferedEvents: [], session: {}, status: 'idle', ...options,
});

test('actual message time wins, then envelope and persisted time; never manufactures a history time', () => {
  const records = [
    { uuid: 'own', message: { timestamp: 100, content: text('first') }, created_at: 900, persisted_at: 901 },
    { uuid: 'created', message: { timestamp: NaN, content: text('second') }, created_at: 200, persisted_at: 902 },
    { uuid: 'persisted', message: { timestamp: 9e20, content: text('third') }, created_at: Infinity, persisted_at: 300 },
    { uuid: 'unknown', message: { content: text('fourth') } },
  ].map((entry) => ({ type: 'user', ...entry }));
  assert.deepEqual(snapshotMessages(snapshot(records)).map(({ id, createdAt }) => [id, createdAt]), [
    ['unknown', undefined], ['persisted', 300], ['created', 200], ['own', 100],
  ]);
});

test('pairs known attachment images only when filename correspondence exists', () => {
  const declared = [{ kind: 'image', name: 'one.png' }, { kind: 'doc', name: 'note.txt' }, { kind: 'image', name: 'two.png' }];
  const present = eventProjectAttachments(declared, [image, image], 2);
  assert.deepEqual(present.attachments.map((item) => [item.name, item.data]), [
    ['one.png', image.data], ['note.txt', undefined], ['two.png', image.data],
  ]);
  const partial = eventProjectAttachments(declared, [image], 2);
  assert.deepEqual(partial.attachments.map((item) => [item.name, item.data]), [
    ['one.png', undefined], ['note.txt', undefined], ['two.png', undefined], ['图片 1', image.data],
  ]);
  assert.deepEqual(eventProjectAttachments([], undefined, 4), { inputImageCount: 4 });
  assert.deepEqual(readProcessImages([{ ...image, mimeType: 'text/html' }], 1), { count: 1, images: [] });
});

test('authorized tool bytes and count-only records survive history and subsequent cumulative frames', () => {
  const records = [
    { type: 'user', uuid: 'input', message: { content: [image], details: { imageCount: 2 } } },
    { type: 'assistant', uuid: 'assistant', message: { content: [tool], stopReason: 'toolUse' } },
    { type: 'toolResult', uuid: 'tool', message: { toolCallId: tool.id, content: [image], imageCount: 3 } },
  ];
  const messages = snapshotMessages(snapshot(records));
  assert.equal(messages[1].inputImageCount, 2);
  assert.equal(messages[0].blocks[0].processImages.count, 3);
  assert.equal(messages[0].blocks[0].processImages.images[0].data, image.data);
  const refreshed = upsertMessage(messages, {
    id: 'assistant', role: 'assistant', blocks: [{ kind: 'tool', id: tool.id, name: tool.name,
      output: '', state: 'running', processImages: { count: 4, images: [] } }],
  });
  assert.equal(refreshed[0].blocks[0].processImages.count, 4);
  assert.equal(refreshed[0].blocks[0].processImages.images[0].data, image.data);
  const turn = buildRows(refreshed, false, describeProcessItem).find((row) => row.kind === 'turn').turn;
  assert.deepEqual(turn.pieces.flatMap((piece) => piece.kind === 'process' ? piece.items : [])
    .filter((item) => item.kind === 'images').map((item) => [item.previews.count, item.previews.images.length]), [[2, 1], [4, 1]]);
});

test('count-only tool result arriving while a project history request is in flight stays count-only', () => {
  const recovered = snapshotMessagesWithBuffer(snapshot([], { status: 'running', eventSequence: 1 }), [
    { type: 'turn_start', eventSequence: 2 },
    { type: 'message', eventSequence: 3, blocks: [tool], partial: true },
    { type: 'tool_result', eventSequence: 4, toolCallId: tool.id, imageCount: 5 },
  ]);
  assert.deepEqual(recovered.messages[0].blocks[0].processImages, { count: 5, images: [] });
});
