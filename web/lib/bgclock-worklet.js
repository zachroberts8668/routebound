// Beat for lib/bgclock.mjs: runs on the audio thread, which the system doesn't throttle for a hidden page.
// A render quantum is 128 samples; every 4th one is ~10.7 ms at 48 kHz (~93.7 beats per second).
class BgClockBeat extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = 0;
  }

  process() {
    if (++this.n % 4 === 0) this.port.postMessage(0);
    return true;
  }
}
registerProcessor('bgclock', BgClockBeat);
