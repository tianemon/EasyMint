// Each agent owns one session journal. Serialize turns even while a session is opening or being disposed.
export class MintBotAgentPool {
  private readonly tails = new Map<string, Promise<void>>();

  busy(agentId: string): boolean {
    return this.tails.has(agentId);
  }

  run(agentId: string, execute: () => Promise<void>): Promise<void> {
    const previous = this.tails.get(agentId) ?? Promise.resolve();
    const turn = previous.then(execute);
    const tail = turn.catch(() => {});
    this.tails.set(agentId, tail);
    void tail.then(() => {
      if (this.tails.get(agentId) === tail) this.tails.delete(agentId);
    });
    return turn;
  }
}

export function requestsFreshSession(text: string): boolean {
  return text.split(/[，。！？；,;!?\n]/u).some(clause => {
    if (/(?:不要|别|勿)(?:再)?(?:复用|沿用|用上次|用之前|用当前)|do not reuse|don't reuse/i.test(clause)) return true;
    const fresh = /(?:新(?:建|开|的)?(?:一个|个)?(?:后台|项目|调查)?(?:会话|代理)|(?:new|fresh) (?:background |project )?(?:chat|session|agent))/i.exec(clause);
    return !!fresh && !/(?:不要|别|不必|不用|勿|do not |don't )\s*(?:开|创建|create |start )?(?:一个|a )?\s*$/i.test(clause.slice(0, fresh.index));
  });
}

/** Resolve an affirmative user reference against all candidate titles, independently of the model. */
export function addressedSession(text: string, sessions: { sessionId: string; title: string }[], currentId?: string) {
  if (requestsFreshSession(text)) return undefined;
  const names = new Map<string, Set<string>>();
  function add(name: string, id: string) {
    const key = name.trim().toLowerCase();
    if (!key) return;
    const ids = names.get(key) ?? new Set<string>();
    ids.add(id);
    names.set(key, ids);
  }
  for (const session of sessions) add(session.title, session.sessionId);
  if (currentId) {
    for (const name of ["当前会话", "这个会话", "本会话", "current chat", "current session", "this chat", "this session"]) add(name, currentId);
  }
  const candidates = [...names.keys()].sort((a, b) => b.length - a.length);
  const targets = new Set<string>();
  const closers: Record<string, string> = { "「": "」", "『": "』", "《": "》", "“": "”", '"': '"', "'": "'" };
  for (const clause of text.toLowerCase().split(/[，。！？；,;!?\n]/u)) {
    if (/(?:不要|不许|不能|别|避免|不用|勿|do not|don't|never)/iu.test(clause)) continue;
    for (const match of clause.matchAll(/(?:派给|发给|交给|转给|发送到|交由|让|使用|继续用|send to |assign to |use )\s*(?:名为\s*)?/giu)) {
      const rest = clause.slice(match.index + match[0].length);
      const close = closers[rest.charAt(0)];
      if (close) {
        const end = rest.indexOf(close, 1);
        const quoted = end > 0 && names.get(rest.slice(1, end));
        if (!quoted) throw new Error("找不到指名的会话，请核对完整标题。");
        for (const id of quoted) targets.add(id);
        continue;
      }
      const name = candidates.find(name => rest.startsWith(name) &&
        !(/[a-z0-9_]$/i.test(name) && /^[a-z0-9_]/i.test(rest.slice(name.length))));
      if (name) for (const id of names.get(name)!) targets.add(id);
    }
  }
  if (targets.size > 1) throw new Error("这条指令对应多个会话，请说明要交给哪一个。");
  return targets.values().next().value;
}
