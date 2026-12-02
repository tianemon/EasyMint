import type { MintBotHandoff } from "../mintbot-handoff";

/** A deterministic main-session policy for tests that only need an already published conversation item. */
export function adoptPendingReports(ledger: MintBotHandoff): number {
  let count = ledger.publishPending();
  for (let event = ledger.claimMainEvent(); event; event = ledger.claimMainEvent()) {
    const text = event.evidence.map(source => source.text).join("\n\n");
    const outcome = event.kind === "decision" || event.kind === "wait-decision" ? "needs_user" :
      event.kind === "incomplete" || event.kind === "status" ||
      (event.kind === "wait-results" && ledger.details(event.taskId)[0]?.state === "attention") ? "partial" : "delivered";
    if (!ledger.settleMainEvent(event.id,{outcome,...(event.kind === "final" ? {} : {text,projects:[]})})) throw new Error("Temporary fixture failed to settle " + event.id);
    count += ledger.publishPending();
  }
  return count;
}
