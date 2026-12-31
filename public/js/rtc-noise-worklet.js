import createRNNWasmModule from '../wasm/rnnoise.js';

const FRAME_SIZE = 480; // RNNoise requires 480 samples (10 ms at 48 kHz)
const INT16_SCALE = 32768;

/**
 * AudioWorkletProcessor wrapping RNNoise WASM for low-latency off-thread noise suppression.
 * Runs cleanly on the dedicated audio rendering thread with automatic bypass toggle.
 */
class RnnoiseProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.enabled = options?.processorOptions?.enabled !== false;
    this.ready = false;
    this.module = null;
    this.state = 0;
    this.bufPtr = 0;
    this.inQueue = new Float32Array(FRAME_SIZE * 4);
    this.inLen = 0;
    this.outQueue = new Float32Array(FRAME_SIZE * 4);
    this.outRead = 0;
    this.outWrite = 0;
    this.outLen = 0;

    this.port.onmessage = (ev) => {
      if (typeof ev.data?.enabled === 'boolean') this.enabled = ev.data.enabled;
    };

    const wasmBinary = options?.processorOptions?.wasmBinary;
    if (wasmBinary) {
      createRNNWasmModule({ wasmBinary })
        .then((mod) => {
          this.module = mod;
          this.state = mod._rnnoise_create();
          this.bufPtr = mod._malloc(FRAME_SIZE * 4);
          this.ready = Boolean(this.state && this.bufPtr);
        })
        .catch(() => {
          this.ready = false;
        });
    }
  }

  processFrame() {
    const heap = this.module.HEAPF32;
    const base = this.bufPtr >> 2;
    for (let i = 0; i < FRAME_SIZE; i++) {
      heap[base + i] = this.inQueue[i] * INT16_SCALE;
    }
    this.module._rnnoise_process_frame(this.state, this.bufPtr, this.bufPtr);
    const cap = this.outQueue.length;
    for (let i = 0; i < FRAME_SIZE; i++) {
      if (this.outLen < cap) {
        this.outQueue[this.outWrite] = heap[base + i] / INT16_SCALE;
        this.outWrite = (this.outWrite + 1) % cap;
        this.outLen++;
      }
    }
    // Shift remaining samples left
    this.inLen -= FRAME_SIZE;
    if (this.inLen > 0) this.inQueue.copyWithin(0, FRAME_SIZE, FRAME_SIZE + this.inLen);
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;
    if (!input) {
      output.fill(0);
      return true;
    }

    if (!this.ready || !this.enabled) {
      output.set(input);
      return true;
    }

    // Push incoming 128-sample block into input queue
    if (this.inLen + input.length <= this.inQueue.length) {
      this.inQueue.set(input, this.inLen);
      this.inLen += input.length;
    }

    // Denoise every full 480-sample frame available
    while (this.inLen >= FRAME_SIZE) {
      this.processFrame();
    }

    // Drain denoised samples to output (fall back cleanly while warming up)
    const cap = this.outQueue.length;
    if (this.outLen >= output.length) {
      for (let i = 0; i < output.length; i++) {
        output[i] = this.outQueue[this.outRead];
        this.outRead = (this.outRead + 1) % cap;
        this.outLen--;
      }
    } else {
      output.set(input);
    }
    return true;
  }
}

registerProcessor('rnnoise-processor', RnnoiseProcessor);
