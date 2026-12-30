// Also shipped in EasyMintMobile. Keep the two clients on the same wire contract.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { TurnView } from './turns';

export interface CardNode {
  type: 'text' | 'column' | 'row' | 'bars' | 'metric' | 'list' | 'checklist' | 'input' | 'button';
  groupBy?: 'folder' | 'detail';
  id?: string;
  title?: string;
  text?: string;
  placeholder?: string;
  action?: string;
  children?: CardNode[];
  items?: Array<{ id: string; label: string; detail?: string; value?: number }>;
}
type Receipt = { uiId: string; revision: number; fallback: string };
type Values = Record<string, string | string[]>;
type Card = Receipt & {
  version: number;
  root: CardNode;
  values: Values;
  receipt?: string;
  stale?: boolean;
  pinned?: boolean;
};
type Source = {
  request(data: unknown): Promise<Card | { submitted: true }>;
  watch(id: string, refresh: () => void): () => void;
};
export const CardSource = createContext<Source | null>(null);

export function cardCalls(turn: TurnView) {
  const cards = new Map<string, Receipt>();
  for (const piece of turn.pieces) {
    if (piece.kind !== 'process') continue;
    for (const item of piece.items) {
      if (item.kind !== 'tool' || item.tool.name !== 'render_ui' || item.tool.state !== 'done') continue;
      try {
        const ref = JSON.parse(item.tool.output);
        if (
          ref?.state === 'stored' &&
          typeof ref.uiId === 'string' &&
          typeof ref.fallback === 'string' &&
          Number.isSafeInteger(ref.revision) &&
          ref.revision > (cards.get(ref.uiId)?.revision ?? 0)
        )
          cards.set(ref.uiId, ref);
      } catch {
        /* Partial streams and tool errors remain in the transcript. */
      }
    }
  }
  return [...cards.values()];
}

export function useProjectCard({ uiId, revision }: Receipt) {
  const source = useContext(CardSource);
  const [card, setCard] = useState<Card>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const actions = useRef<{
    edit: (field: string, value: string | string[]) => void;
    run: (op: Record<string, unknown>) => void;
    reload: () => void;
  } | null>(null);
  useEffect(() => {
    setCard(undefined);
    setError('');
    setNotice('');
    setBusy(false);
    if (!source) return;
    const id = { uiId, revision };
    let live = true,
      locked = false,
      failed = false,
      dirty = false,
      loading = false,
      invalidated = false;
    let current: Card | undefined;
    let pending = Promise.resolve();
    const fail = (e: unknown) => {
      failed = true;
      if (live) setError(e instanceof Error ? e.message : String(e));
    };
    const read = async () => {
      if (!live || dirty || failed || locked || loading) return;
      loading = true;
      invalidated = false;
      try {
        const result = await source.request({ ...id, action: 'card' });
        if ('submitted' in result) throw Error('卡片读取失败');
        if (live && !dirty && !locked && !failed) {
          current = result;
          setCard(result);
        }
      } catch (e) {
        if (!dirty && !locked) fail(e);
      } finally {
        loading = false;
        if (invalidated) void read();
      }
    };
    // Serialize writes against the host's version and coalesce input while
    // another save is in flight. Never silently overwrite another device.
    const save = async () => {
      if (!current || !dirty || failed) return;
      const values = current.values;
      try {
        const result = await source.request({ ...id, action: 'select', version: current.version, values });
        if ('submitted' in result) throw Error('保存失败');
        if (current.values === values) {
          current = result;
          dirty = false;
        } else current = { ...current, version: result.version };
        if (live) setCard(current);
        if (invalidated && !dirty && !locked) void read();
      } catch (e) {
        fail(e);
      }
    };
    actions.current = {
      edit(field, value) {
        if (!live || !current || locked || failed || current.stale) return;
        dirty = true;
        current = { ...current, receipt: undefined, values: { ...current.values, [field]: value } };
        setCard(current);
        setNotice('');
        pending = pending.then(save);
      },
      run(op) {
        if (!live || !current || locked || failed || current.stale) return;
        locked = true;
        setBusy(true);
        setNotice('');
        void pending
          .then(async () => {
            if (!live || failed || !current || dirty) return;
            const version = op.action === 'pin' ? {} : { version: current.version };
            const result = await source.request({ ...id, ...version, ...op });
            if (!live) return;
            if ('submitted' in result) setNotice('已发到当前会话');
            else {
              current = result;
              setCard(result);
            }
          })
          .catch(fail)
          .finally(() => {
            locked = false;
            if (live) setBusy(false);
            if (invalidated) void read();
          });
      },
      reload() {
        if (locked || loading || (dirty && !failed)) return;
        failed = false;
        dirty = false;
        current = undefined;
        setError('');
        setNotice('');
        setCard(undefined);
        void read();
      },
    };
    const off = source.watch(uiId, () => {
      invalidated = true;
      if (!dirty && !locked) void read();
    });
    void read();
    return () => {
      live = false;
      off();
      actions.current = null;
    };
  }, [source, uiId, revision]);
  return {
    card,
    error,
    notice,
    busy,
    available: !!source,
    locked: busy || !!error || !!card?.stale,
    reload: () => actions.current?.reload(),
    edit: (field: string, value: string | string[]) => actions.current?.edit(field, value),
    press: (node: CardNode, path: number[]) =>
      actions.current?.run(
        node.action === 'submit' ? { action: 'submit', path } : { action: 'act', button: node.action },
      ),
    pin: () =>
      actions.current?.run({ action: 'pin', title: card?.pinned ? null : card?.root.title || card?.fallback }),
  };
}
