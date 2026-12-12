// Joy-Con samples from the Android app (window.JoyConNative, see JoyConSensors.kt).
//
// Android's input-device sensors deliver m/s² and rad/s (SensorInputMapper converts the
// kernel's g and °/s), but Sensor.maximumRange still reports the kernel ranges (7 g,
// 2299 °/s). Timestamps follow the controller's clock rather than elapsedRealtime, so they
// are mapped onto performance.now() with the smallest observed delay: that keeps the
// controller's spacing and never puts a sample in the future.

const STANDARD_GRAVITY = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;

export function describePad(info) {
  return {
    ...info,
    gyroLimitDps: info.gyroMaxRange > 50 ? info.gyroMaxRange : info.gyroMaxRange * RAD_TO_DEG,
    accLimitG: info.accMaxRange < 20 ? info.accMaxRange : info.accMaxRange / STANDARD_GRAVITY,
  };
}

/**
 * onPads(list): every time the set of connected Joy-Cons changes (and once at start).
 * onSample(id, t, a, g, sensorMs, counts): t in page ms, a in g, g in °/s.
 */
export function connectNative(native, { onPads, onSample }) {
  const clocks = new Map(); // id -> {offset, last}

  const toPageTime = (id, sensorMs, arrivedAt) => {
    let clock = clocks.get(id);
    if (!clock || sensorMs < clock.last - 1000) clock = { offset: null, last: sensorMs }; // clock reset
    clock.last = sensorMs;
    const offset = arrivedAt - sensorMs;
    if (clock.offset === null || offset < clock.offset) clock.offset = offset;
    clocks.set(id, clock);
    return sensorMs + clock.offset;
  };

  // Other modules (AI 解签) add their own handlers to the same object.
  window.JoyConNativeEvents = Object.assign(window.JoyConNativeEvents ?? {}, {
    onPads(list) {
      onPads(list.map(describePad));
    },
    onBatch(batch) {
      const now = performance.now();
      for (const p of batch.pads) {
        const counts = { acc: p.acc, gyro: p.gyro };
        for (const s of p.s) {
          const sensorMs = s[0] / 1e6;
          onSample(
            p.id,
            toPageTime(p.id, sensorMs, now),
            [s[1] / STANDARD_GRAVITY, s[2] / STANDARD_GRAVITY, s[3] / STANDARD_GRAVITY],
            [s[4] * RAD_TO_DEG, s[5] * RAD_TO_DEG, s[6] * RAD_TO_DEG],
            sensorMs,
            counts,
          );
        }
      }
    },
  });
  onPads(JSON.parse(native.pads()).map(describePad));
}
