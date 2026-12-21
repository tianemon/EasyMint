import { z } from "zod";

/** The version comes from the portable MiBo bundle, never the desktop app. */
export const miBoUpdateVersion = z.string().max(64).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:dev|rc)\.[1-9]\d*)?$/u);
export const miBoBundleMaxBytes = 96 * 1024 * 1024;
export const miBoRuntimeRef=z.object({version:miBoUpdateVersion,sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
export type MiBoRuntimeRef=z.infer<typeof miBoRuntimeRef>;
export const miBoBundleOfferHeader = "x-easymint-mibo-bundle";
export const miBoBundleInstanceHeader = "x-easymint-update-instance";
export const miBoUpdateDeviceHeader = "x-easymint-update-device";
export const miBoUpdateEventsPath = "/host-update/events";
export const miBoHostUpdateEvents = z.object({ protocol: z.literal(1), port: z.int().min(1).max(65535).optional() }).strict();
export type MiBoHostUpdateEvents = z.infer<typeof miBoHostUpdateEvents>;
export const miBoBundledRelease = z.object({
  schema: z.literal(2), version: miBoUpdateVersion, sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  size: z.number().int().positive().max(miBoBundleMaxBytes), guardVersion: miBoUpdateVersion.optional(),
}).strict();
export type MiBoBundledRelease = z.infer<typeof miBoBundledRelease>;
export const miBoRuntimeComponents = z.object({
  schema: z.literal(1), workerVersion: miBoUpdateVersion, guardVersion: miBoUpdateVersion,
  workerIpc: z.int().positive(), guardWorkerIpc: z.tuple([z.int().positive(),z.int().positive()]),
}).strict().refine(value => value.guardWorkerIpc[0] <= value.guardWorkerIpc[1]);
export type MiBoRuntimeComponents = z.infer<typeof miBoRuntimeComponents>;
export const miBoHostUpdateStep=z.enum(["receiving","received","unpacking","installing","restarting"]);
export type MiBoHostUpdateStep=z.infer<typeof miBoHostUpdateStep>;
export const miBoHostUpdateRollback=z.enum(["attempting","succeeded","failed"]);
export type MiBoHostUpdateRollback=z.infer<typeof miBoHostUpdateRollback>;
export const miBoHostUpdateActor=z.object({deviceId:z.uuid(),label:z.string().min(1).max(128)}).strict();
export type MiBoHostUpdateActor=z.infer<typeof miBoHostUpdateActor>;
export const miBoHostUpdateTransfer=z.object({
  receivedBytes:z.number().int().nonnegative().max(miBoBundleMaxBytes),totalBytes:z.number().int().positive().max(miBoBundleMaxBytes),
}).strict();
export const miBoUpdateReceiveFailure=z.enum(["interrupted","integrity","permission","storage"]);
export type MiBoUpdateReceiveFailure=z.infer<typeof miBoUpdateReceiveFailure>;
export const miBoHostUpdateState = z.object({
  protocol: z.literal(1), instanceId: z.uuid(), current: z.string().max(128),
  available: miBoUpdateVersion.optional(),
  source: z.literal("bundle").optional(),
  phase: z.enum(["idle", "preparing", "restarting", "succeeded", "failed"]),
  target: miBoUpdateVersion.optional(), error: z.string().max(768).optional(),
  guardVersion: miBoUpdateVersion.optional(), availableGuard: miBoUpdateVersion.optional(), targetGuard: miBoUpdateVersion.optional(),
  updateId:z.uuid().optional(),step:miBoHostUpdateStep.optional(),transfer:miBoHostUpdateTransfer.optional(),
  failedStep:miBoHostUpdateStep.optional(),rollback:miBoHostUpdateRollback.optional(),triggeredBy:miBoHostUpdateActor.optional(),
}).strict();
export type MiBoHostUpdateState = z.infer<typeof miBoHostUpdateState>;
export const miBoHostUpdateEvent = z.object({
  protocol: z.literal(1), epoch: z.uuid(), sequence: z.int().nonnegative(), workerReady: z.boolean(),
  workerState:z.enum(["starting","ready","stopping","stopped","failed"]).optional(),
  guardVersion: miBoUpdateVersion, state: miBoHostUpdateState,
}).strict();
export type MiBoHostUpdateEvent = z.infer<typeof miBoHostUpdateEvent>;
// The host reports actual launcher state independently of the business service.
export const miBoHostRecovery = z.object({
  instanceId:z.uuid(), workerState:z.enum(["starting","ready","stopping","stopped","failed"]),
  canRestart:z.boolean(),
}).strict();
export type MiBoHostRecovery = z.infer<typeof miBoHostRecovery>;
export const miBoHostRecoveryStatusPath = "/host-recovery/status";
export const miBoHostRecoveryRestartPath = "/host-recovery/restart";
export const miBoHostUpdateQuery = z.object({instanceId:z.uuid(),bundle:miBoBundledRelease.optional(),progress:z.literal(true).optional(),components:z.literal(true).optional()}).strict();
// Private, pre-ready process IPC only. No address, bearer, worker logs or profile data.
export const miBoColdStartEvent = z.object({
  type: z.literal("mibo-boot/status"),
  state: z.enum(["guard-starting", "worker-starting", "recovering", "failed"]),
}).strict();
export type MiBoColdStartState = z.infer<typeof miBoColdStartEvent>["state"];
export const miboWorkerReadyMs = 55_000;
export const miboWorkerStopMs = 15_000;
// A guard can drain both failed selections before starting the bundled worker.
export const miboGuardBootMs = 3*miboWorkerReadyMs+2*miboWorkerStopMs+5_000;
// A cold launcher can drain one failed guard, then start the last healthy pair.
export const miboLocalBootMs = 2*miboGuardBootMs+miboWorkerStopMs+10_000;
