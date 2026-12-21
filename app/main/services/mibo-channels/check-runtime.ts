import assert from "node:assert/strict";
import { connectionTool, noticeTools } from "./tools";

/** Exercise the shipped tool code and its in-memory MCP handshake. No credentials, I/O or provider requests. */
export async function checkChannelRuntime() {
  const signal = new AbortController().signal;
  const sentinel = "offline-channel-check";
  const read = connectionTool({
    toolAccess(channel, owner, action) {
      assert.equal(channel, "qq");
      assert.equal(action, "status");
      assert.equal(owner.canManage(), true);
      return { channel, enabled: false, status: "disabled", ownerLinked: false, pairingCandidateAvailable: false,
        privateSenderAvailable: false, autoWake: false, mode: "credentials", credentialsReady: false };
    },
  }, "offline", () => true);
  // This capability consumes only the call arguments and signal, never a model session.
  const receipt = await read.execute("offline", { channel: "qq", action: "status" }, signal, undefined, {} as never);
  const content = receipt.content[0];
  assert.ok(content?.type === "text" && JSON.parse(content.text).status === "disabled");
  const delivered: string[] = [];
  const job = noticeTools({
    notice: { id: "offline", channel: "qq", sender: "test", peer: "test", text: "", received: 0 },
    signal, history: () => [], saveLocalOutput: () => {}, finish: () => {},
    reply: async text => { delivered.push(text); },
  }, signal);
  await job.reply(sentinel);
  assert.deepEqual(delivered, [sentinel]);
  assert.ok(job.complete());
  const { renderChannelFormula } = await import("./formula-png");
  const png = await renderChannelFormula("x^2=1", () => true);
  assert.ok(png?.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")), "Platform formula rendering failed");
}
