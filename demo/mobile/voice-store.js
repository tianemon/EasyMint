// The voice demo never reads or changes a device's real credentials.
const values = new Map([["easymint.mibo.device-voice.v1.provider", "qwen"]]);
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 0;
export async function getItemAsync(key) { return values.get(key) ?? null; }
export async function setItemAsync(key, value) { values.set(key, value); }
export async function deleteItemAsync(key) { values.delete(key); }
