import type { AgentSession } from "../pi-sdk";

// Pi 1.11 keeps hidden declarations active, so the operation itself must
// also check whether the current turn has a user-facing chat surface.
const displays = new WeakMap<AgentSession, { scheduled: boolean }>();
export function createProjectDisplay() {
  const state = { scheduled: false };
  return {
    bind(session: AgentSession) {
      displays.set(session, state);
    },
    check() {
      if (state.scheduled) throw Error("本次执行没有交互界面");
    },
    prepareLoadout() {
      return { hiddenDeclarations: state.scheduled ? ["ui_catalog", "render_ui"] : [] };
    },
  };
}

export function projectTurnDisplay(session: AgentSession, scheduled: boolean) {
  const display = displays.get(session);
  if (display) display.scheduled = scheduled;
}
