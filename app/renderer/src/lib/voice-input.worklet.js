class VoicePcmCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(2048);
  length = 0;
  stopped = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.stopped = true;
      this.flush();
      this.port.postMessage(null);
    };
  }

  flush() {
    if (!this.length) return;
    const chunk = this.buffer.slice(0, this.length);
    this.port.postMessage(chunk, [chunk.buffer]);
    this.length = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    for (const sample of inputs[0]?.[0] ?? []) {
      this.buffer[this.length++] = sample;
      if (this.length === this.buffer.length) this.flush();
    }
    return true;
  }
}

registerProcessor("voice-pcm-capture", VoicePcmCapture);
