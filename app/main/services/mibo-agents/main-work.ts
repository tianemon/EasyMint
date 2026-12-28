import type { MainWorkClaim, MintBotHandoff } from "../mintbot-handoff";
import type { MintBotInputs } from "../mintbot-inputs";
import type { AgentSession } from "../pi-sdk";
import { mintBotTaskResume } from "../mintbot-event-journal";
import { maskSecrets } from "../../utils/secret-mask";

export type MainWorkTurn = {
  kind: "resume";
  claim: MainWorkClaim;
  authority: ReturnType<MintBotInputs["beginMainWork"]>;
};

/** Only the ordinary main queue calls claim(). No timer, second model loop
 * or replay of the user's prompt. A newer input can arrive during SDK open,
 * so admission and ownership are checked again just before starting. */
export function mainWorkContinuity(options: {
  inputs: MintBotInputs;
  ledger: MintBotHandoff;
  channelPending: () => boolean;
  delegated: (taskId: string) => boolean;
  process: (turn: MainWorkTurn) => Promise<unknown>;
  error: (error: unknown) => void;
}) {
  const { inputs, ledger, channelPending, delegated } = options;
  return {
    finish(id: string, issue?: string) {
      try {
        ledger.finishMainWork(id, inputs.frontier().accepted, { channelPending: channelPending(), issue });
      } catch (error) {
        options.error(error);
      }
    },
    recover(restoreFiles: (id: string) => void) {
      for (const id of ledger.activeMainWork()) {
        let issue: string | undefined;
        if (!inputs.current(id) && inputs.currentDelivery(id)) {
          try {
            restoreFiles(id);
          } catch {
            issue = "表格结果未通过恢复校验，请先核对已有文件。";
          }
        }
        ledger.finishMainWork(id, inputs.frontier().accepted, { channelPending: channelPending(), recovering: true, issue });
      }
    },
    claim(through: number) {
      const claim = ledger.claimMainWork(inputs.generation, through, delegated);
      if (!claim) return;
      return async () => {
        try {
          const authority = inputs.beginMainWork(claim.id, claim.requestId, claim.tasks[0]!);
          await options.process({ kind: "resume", claim, authority });
        } catch (error) {
          ledger.finishMainWork(claim.id, through, { issue: "无法恢复原委托，请核对任务。" + maskSecrets(String(error)) });
        } finally {
          inputs.endMainWork(claim.id);
        }
      };
    },
    admit({ claim, authority }: MainWorkTurn) {
      if (inputs.pending() || channelPending()) return;
      if (!inputs.ownsHistoryRequest(claim.requestId, authority.clientId) ||
          (authority.origin === "chat" && !inputs.executingChat(claim.id))) {
        throw Error("无法确认任务的原始委托。");
      }
      const tasks = ledger.startMainWork(claim, delegated);
      if (!tasks.length) return;
      return {
        customType: mintBotTaskResume,
        display: false,
        details: { origin: claim.requestId },
        content: "插话后的未完任务（续做事件） " + JSON.stringify(tasks),
      };
    },
    async run(session: AgentSession, message: Parameters<AgentSession["sendCustomMessage"]>[0], signal: AbortSignal) {
      const abort = () => { void session.abort().catch(options.error); };
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await session.sendCustomMessage(message, { triggerTurn: true });
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}
