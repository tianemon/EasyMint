import {z} from "zod";
import { miBoRuntimeRef,miBoUpdateVersion } from "../../shared/mibo-host-update";
export const workerWitness=z.object({type:z.literal("mibo-host/ready"),version:miBoUpdateVersion,workerIpc:z.int().positive().default(1),
  address:z.object({instanceId:z.uuid(),url:z.url()}).passthrough()});
export const runtimeStatus=z.object({type:z.literal("mibo-runtime/status"),workerState:z.enum(["starting","ready","stopping","stopped","failed"]),
  instanceId:z.uuid().optional(),version:miBoUpdateVersion.optional(),ipc:z.int().positive().optional()}).strict();
export type RuntimeStatus=z.infer<typeof runtimeStatus>;
export const guardBootstrap=z.object({baseVersion:miBoUpdateVersion,baseResources:z.string().optional(),bootstrap:z.boolean(),pendingUpdateId:z.uuid().optional()}).strict();
export const replaceWorker=z.object({type:z.literal("mibo-runtime/replace-worker"),updateId:z.uuid(),candidate:miBoRuntimeRef,
  instanceId:z.uuid(),deviceId:z.uuid()}).strict();
export const selectGuard=z.object({type:z.literal("mibo-runtime/select-guard"),updateId:z.uuid(),candidate:miBoRuntimeRef,
  instanceId:z.uuid(),deviceId:z.uuid(),version:miBoUpdateVersion,workerChanged:z.boolean()}).strict();
export const stopCandidate=z.object({type:z.literal("mibo-runtime/stop-candidate"),updateId:z.uuid(),version:miBoUpdateVersion}).strict();
export const runtimeReply=z.object({type:z.literal("mibo-runtime/reply"),updateId:z.uuid(),ok:z.boolean()}).strict();
export const splitGuardReady=z.object({type:z.literal("mibo-runtime/guard-ready"),port:z.int().min(1).max(65535),version:miBoUpdateVersion}).strict();
export const workerCommitted=z.object({type:z.literal("mibo-runtime/worker-committed"),updateId:z.uuid()}).strict();
export const workerRestartRequest=z.object({type:z.literal("mibo-runtime/worker-restart"),updateId:z.uuid(),
  deviceId:z.uuid(),instanceId:z.uuid()}).strict();
export const guardRestartRequest=z.object({type:z.literal("mibo-runtime/guard-restart"),id:z.uuid(),
  deviceId:z.uuid(),instanceId:z.uuid()}).strict();
export const guardManagementReply=z.object({type:z.literal("mibo-runtime/guard-management"),id:z.uuid(),ok:z.boolean(),version:miBoUpdateVersion.optional()}).strict();
