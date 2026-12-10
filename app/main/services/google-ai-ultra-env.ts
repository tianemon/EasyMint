/** Host-only bootstrap capture. Import before modules that can launch subprocesses.
 * Do not keep OAuth application secrets in the ambient Agent/tool environment.
 */
export const GOOGLE_AI_ULTRA_ENV_KEYS = [
  "EASYMINT_GOOGLE_AI_ULTRA_APPROVED",
  "EASYMINT_GOOGLE_AI_ULTRA_CLIENT_ID",
  "EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET",
  "EASYMINT_GOOGLE_AI_ULTRA_USER_AGENT",
] as const;
const captured: NodeJS.ProcessEnv = {};
for (const key of GOOGLE_AI_ULTRA_ENV_KEYS) {
  captured[key] = process.env[key];
  delete process.env[key];
}
/** Main-process only: not exposed through IPC, settings or child environment. */
export function googleAiUltraHostEnvironment(): NodeJS.ProcessEnv { return { ...captured }; }
