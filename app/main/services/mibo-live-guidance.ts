// Call-local, optional reinforcement for unmistakable spoken controls. Live already hears the
// conversation and handles all other wording itself. No Pi request, transcript promotion or persistence.
import type { VoiceFragment } from "../../shared/mibo-voice";

const cues = {
  work: "For this call, use a neutral professional register and omit personal forms of address until the user changes back. Keep the configured identity and rules. Apply silently; do not announce the adjustment.",
  normal: "End the temporary professional register. Resume the configured conversation style without announcing the change or repeating any earlier reply.",
  short: "Keep the answer to the current topic short, without elaboration, unless the user asks for more. If you have already answered, let the user speak; do not add an acknowledgement.",
  stop: "Drop the current follow-up question and leave the floor to the user. Do not ask it again, comment on the adjustment, or cancel any background task.",
} as const;
type Cue = keyof typeof cues;

function match(text: string): Cue | undefined {
  // Match the entire utterance. Keep quotes, question marks, negations, conditionals, etc.
  const line = text.trim().replace(/\s+/gu, "")
    .replace(/^(?:嗯[，,、]?|请(?:你)?|麻烦你|你先)/u, "")
    .replace(/[。.!！]+$/u, "").replace(/[吧啦]$/u, "");
  if (/^(?:恢复|切换到|切回|进入)工作模式$/u.test(line)) return "work";
  if (/^(?:退出工作模式|切回聊天模式|恢复聊天模式)$/u.test(line)) return "normal";
  if (/^(?:(?:先)?(?:别|不要|不用)(?:再)?展开(?:说)?|简短(?:点|一点)|说重点)$/u.test(line)) return "short";
  if (/^(?:停止(?:当前的?)?追问|(?:先)?(?:别|不要)(?:再)?(?:追问|问)(?:了)?|不聊这个了)$/u.test(line)) return "stop";
}

const quietMs = 850;
const sourceBreakMs = 1400;
const maxCueLength = 50;

export class LiveGuidance {
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private end = -Infinity;
  private work = false;
  private fired = false;
  private text = "";
  private lastStart = -1;
  private ids = new Set<string>();
  constructor(private readonly append: (content: string) => void) {}

  // Only pass validated LiveTurn fragments; incoming and outgoing transcripts may overlap.
  observe(fragment: VoiceFragment): void {
    if (this.closed || fragment.role !== "user" || !fragment.text.trim()) return;
    if (fragment.start < this.end - sourceBreakMs && fragment.end < this.lastStart) return;
    if (fragment.start - this.end >= sourceBreakMs) {
      this.text = ""; this.ids.clear(); this.lastStart = -1; this.fired = false;
    }
    if (this.ids.has(fragment.id)) return;
    this.ids.add(fragment.id);
    clearTimeout(this.timer);
    this.timer = undefined;
    // Late/out-of-order or long utterance? Let Live interpret it; never guess an imperative suffix.
    if (fragment.start < this.lastStart) this.fired = true;
    this.end = Math.max(this.end, fragment.end);
    this.lastStart = Math.max(this.lastStart, fragment.start);
    if (this.fired) return;
    if (this.text.length + fragment.text.length > maxCueLength) { this.fired = true; return; }
    this.text += fragment.text;
    const cue = match(this.text);
    if (!cue || (cue === "normal" && !this.work)) return;

    // Deltas are not finalized turns. Give immediately following qualifications/corrections a
    // chance to invalidate the exact match; never start a second speaking turn to acknowledge it.
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.closed) return;
      this.fired = true;
      if (cue === "work" && this.work) return;
      try {
        this.append(cues[cue]);
        if (cue === "work" || cue === "normal") this.work = cue === "work";
      } catch { /* optional direction: keep the original voice conversation running */ }
    }, quietMs);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.text = "";
    this.ids.clear();
  }
}
