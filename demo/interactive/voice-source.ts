// Substitute only the microphone source at build time. VoiceInputButton keeps its original state machine.
export function appendVoiceTranscript(draft:string, transcript:string) {
  return draft && !/\s$/u.test(draft) ? draft + '\n' + transcript : draft + transcript;
}
export async function startVoiceCapture(signal:AbortSignal) {
  signal.throwIfAborted();
  return {level:()=>.48, stop:async()=>new ArrayBuffer(46)};
}
