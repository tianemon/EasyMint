import type { AccountUsageResult } from "../../shared/provider-usage";

const interval = 5 * 60_000;

/** One desktop clock, independent of tab count. Manual reads bypass the clock. */
export function createUsageRefresh(query: (id: string, force: boolean) => Promise<AccountUsageResult>,
  publish: (id: string, result: AccountUsageResult) => void) {
  let current: string | undefined;
  let visible = false;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  function schedule() {
    clearTimeout(timer);
    if (!current || !visible) return;
    const id = current;
    timer = setTimeout(() => { void refresh(id).catch(() => { /* Keep the last snapshot until the next tick. */ }); }, Math.max(0, due - Date.now()));
  }
  async function refresh(id: string) {
    const version = generation;
    if (current === id) { due = Date.now() + interval; schedule(); }
    const result = await query(id, true);
    if (version === generation && current === id) publish(id, result);
    return result;
  }
  return { refresh, update(id: string | undefined, shown: boolean, invalidate = false) {
    if (invalidate || current !== id) { generation++; current = id; due = 0; }
    visible = shown;
    schedule();
  }};
}
