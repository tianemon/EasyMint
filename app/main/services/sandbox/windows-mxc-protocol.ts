import type { MxcProbeOutput, MxcRequest } from "@anthropic-ai/sandbox-runtime";
import type { WindowsMxcPolicy, WindowsMxcPreparation } from "./windows-mxc-policy";

export type NativeMxcRequest = MxcRequest & {
  containment: { type: "processcontainer"; config?: { filesystem: { enumeratePaths: string[] } } };
  network: {
    egress: { allow?: { to: { cidr: string }[] }[] };
  };
};

export type WindowsMxcRequest =
  | { type: "prepare"; preparation: WindowsMxcPreparation }
  | { type: "probe"; request: NativeMxcRequest }
  | { type: "spawn"; request: NativeMxcRequest };

export type WindowsMxcOutcome = { exitCode: number; timedOut: boolean };
export type WindowsMxcReply =
  | { type: "prepared"; policy: WindowsMxcPolicy }
  | { type: "probed"; result: MxcProbeOutput }
  | { type: "started"; pid: number }
  | { type: "first-output" }
  | { type: "exited"; result: WindowsMxcOutcome }
  | { type: "error"; message: string };
