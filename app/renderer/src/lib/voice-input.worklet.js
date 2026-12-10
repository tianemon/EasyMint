class VoicePcmCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(2048);
  length = 0;
  stopped = false;
  muted = false;
  captureEpoch = 0;

  constructor(options) {
    super();
    this.tagFrames = options?.processorOptions?.tagFrames === true;
    this.port.onmessage = ({ data }) => {
      if (this.tagFrames && data?.type === "mute") {
        this.muted = data.muted;
        this.captureEpoch = data.epoch;
        this.length = 0;
        return;
      }
      this.stopped = true;
      this.flush();
      this.port.postMessage(null);
    };
  }

  flush() {
    if (!this.length) return;
    const chunk = this.buffer.slice(0, this.length);
    this.port.postMessage(this.tagFrames ? { samples: chunk, epoch: this.captureEpoch } : chunk, [chunk.buffer]);
    this.length = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    if (this.muted) return true;
    for (const sample of inputs[0]?.[0] ?? []) {
      this.buffer[this.length++] = sample;
      if (this.length === this.buffer.length) this.flush();
    }
    return true;
  }
}

registerProcessor("voice-pcm-capture", VoicePcmCapture);
