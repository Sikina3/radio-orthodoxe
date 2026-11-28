/* global AudioWorkletProcessor, registerProcessor, sampleRate, currentTime */
// Fixed wire format: mono signed PCM16, 12 kHz; 40 ms per packet.
const WIRE_RATE = 12000;

class RadioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Int16Array(480);
    this.offset = 0;
    this.weight = 0;
    this.sum = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    // Weighted averaging preserves duration across native device sample rates.
    const ratio = sampleRate / WIRE_RATE;
    for (const sample of input) {
      let remaining = 1;
      while (remaining > 1e-8) {
        const amount = Math.min(remaining, ratio - this.weight);
        this.sum += sample * amount;
        this.weight += amount;
        remaining -= amount;
        if (this.weight >= ratio - 1e-8) {
          const value = Math.max(-1, Math.min(1, this.sum / ratio));
          this.packet[this.offset++] = Math.round(value * (value < 0 ? 32768 : 32767));
          this.sum = this.weight = 0;
          if (this.offset === this.packet.length) {
            this.port.postMessage({ pcm: this.packet.buffer, time: currentTime }, [this.packet.buffer]);
            this.packet = new Int16Array(480);
            this.offset = 0;
          }
        }
      }
    }
    // Output stays silent: the broadcaster must not hear their own microphone.
    return true;
  }
}

class RadioPlayback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(WIRE_RATE * 3);
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') { this.reset(); return; }
      if (!(data instanceof ArrayBuffer) || data.byteLength % 2) return;
      const pcm = new Int16Array(data);
      for (const value of pcm) {
        this.buffer[this.write++ % this.buffer.length] = value / (value < 0 ? 32768 : 32767);
      }
      // Never replay seconds of obsolete audio after network congestion.
      if (this.write - this.read > WIRE_RATE * 1.5) {
        this.read = this.write - Math.ceil(this.target * WIRE_RATE);
        this.fade = 0;
      }
    };
  }

  reset() {
    this.read = this.write = 0;
    this.target = 0.32;
    this.playing = false;
    this.fade = 0;
    this.port.postMessage({ buffering: true });
  }

  process(_inputs, outputs) {
    const output = outputs[0]?.[0];
    if (!output) return true;
    output.fill(0);
    const step = WIRE_RATE / sampleRate;
    if (!this.playing) {
      if (this.write - this.read < this.target * WIRE_RATE) return true;
      this.playing = true;
      this.fade = 0;
      this.port.postMessage({ buffering: false });
    }
    for (let i = 0; i < output.length; i++) {
      if (this.read + Math.max(1, step) >= this.write) {
        this.playing = false;
        this.target = Math.min(0.8, this.target + 0.12);
        this.port.postMessage({ buffering: true });
        break;
      }
      const index = Math.floor(this.read);
      const fraction = this.read - index;
      const a = this.buffer[index % this.buffer.length];
      const b = this.buffer[(index + 1) % this.buffer.length];
      this.fade = Math.min(1, this.fade + 1 / (sampleRate * 0.005));
      // Fade only after a restart, never at every network packet boundary.
      output[i] = (a + (b - a) * fraction) * this.fade;
      this.read += step;
    }
    return true;
  }
}

registerProcessor('radio-capture', RadioCapture);
registerProcessor('radio-playback', RadioPlayback);
