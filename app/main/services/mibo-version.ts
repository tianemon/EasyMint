import release from "../../../resources/mibo/release.json";

// esbuild sets the same identifier for the desktop and standalone entry points.
// Unbundled tests use the checked-in target, never Electron's app version.
declare const __MIBO_BUILD_VERSION__: string;
declare const __MIBO_GUARD_VERSION__: string;
export const miBoBuildVersion = typeof __MIBO_BUILD_VERSION__ === "string" ? __MIBO_BUILD_VERSION__ : release.version;
export const miBoGuardVersion = typeof __MIBO_GUARD_VERSION__ === "string" ? __MIBO_GUARD_VERSION__ : release.guardVersion;
export const miBoWorkerIpcVersion = release.workerIpc;
export const miBoGuardIpcCompatibility = [release.guardWorkerIpc[0],release.guardWorkerIpc[1]] as const;
