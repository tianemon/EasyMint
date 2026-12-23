import type { DraftAttachment } from './attachments';
import type { OpenProject, PermissionMode, SessionSnapshot } from '../protocol/types';
import type { RemoteClientLike } from '../transport/client-types';

export const sendUnconfirmed = '未确认电脑收到消息，草稿已保留。请先检查会话，再决定是否重发';

export async function sendProjectInput(client: RemoteClientLike, input: {
  projectId: string;
  sessionId?: string;
  running: boolean;
  text: string;
  attachments: readonly DraftAttachment[];
  permission: PermissionMode;
  thinking: string;
  model: string;
}): Promise<string> {
  const { projectId, sessionId, running, text, permission, thinking, model } = input;
  const attachments = input.attachments.map(({ name, kind, mimeType, data }) => ({ name, kind, mimeType, data }));
  if (sessionId && running) {
    await client.command('session.steer', { projectId, sessionId, data: { text, attachments } });
    return sessionId;
  }
  const result = await client.command<{ sessionId: string }>('session.send', {
    projectId, sessionId,
    data: { text, attachments, permissionMode: permission, thinkingLevel: thinking, ...(!sessionId && model ? { model } : {}) },
  });
  return result.sessionId;
}

/** Reopening after a transport reconnect is a read, not a resend. Reuse the
 * normal snapshot cursor so streamed data during recovery is not discarded. */
export async function readProjectSnapshot(client: RemoteClientLike, projectId: OpenProject['id'], sessionId: string) {
  const events: unknown[] = [];
  const off = client.onEvent((event, envelope) => {
    if (event.channel === 'agent:stream' && envelope.sessionId === sessionId) {
      const { data } = event;
      const fields = typeof data === 'object' && data !== null ? data : {};
      events.push({ ...fields, eventSequence: event.eventSequence });
    }
  });
  try {
    const snapshot = await client.command<SessionSnapshot>('session.snapshot', { projectId, sessionId });
    return { snapshot, events };
  } finally { off(); }
}
