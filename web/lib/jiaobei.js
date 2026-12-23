// Throw detection and 筊 judgement for a pair of Joy-Cons.
//
// Input per sample: page time (ms), acceleration (g) and angular rate (°/s) in the
// Joy-Con's own frame. Thresholds come from real throws recorded on the X8 (see
// tests/fixtures): Bluetooth delivers only ~25 reports/s there, so everything works on
// sparse, irregular samples, and a throw onto a bed barely produces an impact spike.
//
// Face convention: +Z up is the flat side of the block. For a bare Joy-Con that is the
// button side; in the printed shell the buttons face the domed back, see inShell().

import {
  qIdentity, qMul, qNormalize, qRotate, qFromRotationVector, qFromUnitVectors, qSlerp,
  normalize, angleBetween,
} from './quat.js';

export const FACE = { FLAT: 'flat', ROUND: 'round', EDGE: 'edge' };
export const RESULT = { SHENG: 'sheng', XIAO: 'xiao', YIN: 'yin', LI: 'li' };
export const RESULT_TEXT = {
  sheng: { name: '圣杯', note: '一平一凸，神明应允' },
  xiao: { name: '笑杯', note: '两个平面朝上，神明在笑，问题没问清楚' },
  yin: { name: '阴杯', note: '两个凸面朝上，神明不同意' },
  li: { name: '立筊', note: '筊杯立起来了，极少见' },
};

export const DEFAULTS = {
  historyMs: 8000,
  // At rest: gyro bias and accelerometer scale are re-estimated.
  restWindowMs: 400,
  restGyroStdDps: 4,
  restAccStdG: 0.02,
  // Landed: gravity direction steady (soft surfaces keep wobbling a little).
  settleWindowMs: 300,
  settleMaxAngleDeg: 15,
  settleAccMinG: 0.8,
  settleAccMaxG: 1.25,
  // Free fall: |a| dips below fallMaxG, with at least fallMinLow samples under fallLowG.
  fallMaxG: 0.3,
  fallLowG: 0.5,
  fallMinLow: 3,
  // Both blocks must leave the hand within pairWindowMs and land within settleTimeoutMs.
  pairWindowMs: 1500,
  settleTimeoutMs: 5000,
  faceMinZ: 0.6,
  // Complementary filter: how hard gravity pulls the integrated orientation per sample.
  tiltGain: 0.04,
  // Replay starts this long before the first block leaves the hand.
  replayLeadMs: 600,
};

const WORLD_UP = [0, 1, 0];
const DEG_TO_RAD = Math.PI / 180;

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const std = (xs) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

// Turns a reading from a Joy-Con mounted in the printed shell into the block's frame: the
// Joy-Con lies the other way up in there, a half turn about its X axis.
export const inShell = ([x, y, z]) => [x, -y, -z];

export function faceOf(up, minZ = DEFAULTS.faceMinZ) {
  const z = normalize(up)[2];
  if (z > minZ) return FACE.FLAT;
  if (z < -minZ) return FACE.ROUND;
  return FACE.EDGE;
}

export function resultOf(faces) {
  if (faces.includes(FACE.EDGE)) return RESULT.LI;
  const flats = faces.filter((f) => f === FACE.FLAT).length;
  if (flats === 1) return RESULT.SHENG;
  return flats === 2 ? RESULT.XIAO : RESULT.YIN;
}

/**
 * One Joy-Con: orientation (device -> world, world Y up), gyro bias, free-fall and
 * landing detection. push() returns the events this sample produced.
 */
export class PadTracker {
  constructor(key, opts = {}) {
    this.key = key;
    this.o = { ...DEFAULTS, ...opts };
    this.bias = [0, 0, 0];
    this.calibrated = false;
    this.accScale = 1;
    this.q = null;
    this.buffer = []; // {t, a, g, q}; a scaled, g bias-corrected
    this.raw = []; // {t, a, g} as received, for rest estimation
    this.last = null;
    this.lowRun = null;
    this.fall = null;
    this.settled = null;
  }

  push(t, aRaw, gRaw) {
    const events = [];
    const prev = this.last;
    if (prev && aRaw.every((v, i) => v === prev.a[i]) && gRaw.every((v, i) => v === prev.g[i])) {
      return events; // Android repeats the last value when the kernel suppressed an unchanged frame
    }
    this.last = { t, a: aRaw, g: gRaw };
    this.raw.push(this.last);
    while (this.raw.length && this.raw[0].t < t - this.o.restWindowMs * 2) this.raw.shift();

    if (this.checkRest(t)) events.push({ type: 'rest', key: this.key });

    const a = aRaw.map((v) => v * this.accScale);
    const g = gRaw.map((v, i) => v - this.bias[i]);
    const dt = prev ? Math.min(Math.max((t - prev.t) / 1000, 0), 0.1) : 0;
    this.updateOrientation(a, g, dt);

    this.buffer.push({ t, a, g, q: this.q });
    while (this.buffer.length && this.buffer[0].t < t - this.o.historyMs) this.buffer.shift();

    const fall = this.checkFall(t, a);
    if (fall) {
      this.fall = fall;
      this.settled = null;
      events.push({ type: 'fall', key: this.key, fall });
    }
    if (this.fall && !this.settled) {
      const settled = this.checkSettled(t);
      if (settled) {
        this.settled = settled;
        events.push({ type: 'settled', key: this.key, settled });
      }
    }
    return events;
  }

  updateOrientation(a, g, dt) {
    const aMag = Math.hypot(a[0], a[1], a[2]);
    if (!this.q) {
      if (aMag < 0.5) return;
      this.q = qFromUnitVectors(normalize(a), WORLD_UP);
      return;
    }
    let q = qMul(this.q, qFromRotationVector([g[0] * dt * DEG_TO_RAD, g[1] * dt * DEG_TO_RAD, g[2] * dt * DEG_TO_RAD]));
    if (Math.abs(aMag - 1) < 0.15) {
      const measuredUp = qRotate(q, normalize(a));
      q = qMul(qSlerp(qIdentity(), qFromUnitVectors(measuredUp, WORLD_UP), this.o.tiltGain), q);
    }
    this.q = qNormalize(q);
  }

  // Still on a surface: re-estimate gyro bias and accelerometer scale.
  checkRest(t) {
    const win = this.raw.filter((s) => s.t >= t - this.o.restWindowMs);
    if (win.length < 5 || t - win[0].t < this.o.restWindowMs * 0.8) return false;
    for (let k = 0; k < 3; k++) {
      if (std(win.map((s) => s.g[k])) > this.o.restGyroStdDps) return false;
      if (std(win.map((s) => s.a[k])) > this.o.restAccStdG) return false;
    }
    const wasCalibrated = this.calibrated;
    this.bias = [0, 1, 2].map((k) => mean(win.map((s) => s.g[k])));
    this.accScale = 1 / mean(win.map((s) => Math.hypot(s.a[0], s.a[1], s.a[2])));
    this.calibrated = true;
    return !wasCalibrated;
  }

  checkFall(t, a) {
    const mag = Math.hypot(a[0], a[1], a[2]);
    if (mag < this.o.fallLowG) {
      if (!this.lowRun) this.lowRun = { start: t, end: t, count: 0, min: mag };
      this.lowRun.end = t;
      this.lowRun.count++;
      this.lowRun.min = Math.min(this.lowRun.min, mag);
      return null;
    }
    const run = this.lowRun;
    this.lowRun = null;
    if (run && run.min < this.o.fallMaxG && run.count >= this.o.fallMinLow) return run;
    return null;
  }

  checkSettled(t) {
    const win = this.buffer.filter((s) => s.t > this.fall.end && s.t >= t - this.o.settleWindowMs);
    if (win.length < 4 || t - win[0].t < this.o.settleWindowMs * 0.8) return null;
    const mags = win.map((s) => Math.hypot(s.a[0], s.a[1], s.a[2]));
    if (Math.min(...mags) < this.o.settleAccMinG || Math.max(...mags) > this.o.settleAccMaxG) return null;
    const up = normalize([0, 1, 2].map((k) => mean(win.map((s) => s.a[k]))));
    const maxAngle = this.o.settleMaxAngleDeg * DEG_TO_RAD;
    if (win.some((s) => angleBetween(s.a, up) > maxAngle)) return null;
    return { t, up, face: faceOf(up, this.o.faceMinZ) };
  }

  reset() {
    this.fall = null;
    this.settled = null;
    this.lowRun = null;
  }
}

/**
 * The pair: waits for both blocks to leave the hand and land, then reports the result.
 * Events passed to onEvent: calibrated, airborne, incomplete, timeout, result.
 */
export class ThrowJudge {
  constructor({ onEvent = () => {}, ...opts } = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.onEvent = onEvent;
    this.pads = new Map(); // key -> PadTracker
    this.state = 'idle';
    this.throwStart = null;
    this.now = 0;
  }

  setPads(keys) {
    for (const key of keys) if (!this.pads.has(key)) this.pads.set(key, new PadTracker(key, this.o));
    for (const key of [...this.pads.keys()]) if (!keys.includes(key)) this.pads.delete(key);
    this.cancel();
  }

  get ready() {
    return this.pads.size === 2 && [...this.pads.values()].every((p) => p.calibrated);
  }

  push(key, t, a, g) {
    const pad = this.pads.get(key);
    if (!pad) return;
    this.now = Math.max(this.now, t);
    for (const event of pad.push(t, a, g)) this.handle(pad, event);
    this.checkTimeouts();
  }

  handle(pad, event) {
    if (event.type === 'rest') {
      this.onEvent({ type: 'calibrated', key: pad.key, ready: this.ready });
      return;
    }
    if (this.pads.size !== 2) return;
    if (event.type === 'fall') {
      if (this.state === 'idle') {
        // A fall the other pad had long before (a stray jolt) is not part of this throw.
        for (const other of this.pads.values()) {
          if (other !== pad && other.fall && other.fall.start < event.fall.start - this.o.pairWindowMs) other.reset();
        }
        this.state = 'airborne';
        this.throwStart = Math.min(...[...this.pads.values()].filter((p) => p.fall).map((p) => p.fall.start));
        this.onEvent({ type: 'airborne', key: pad.key });
      }
      return;
    }
    if (event.type === 'settled' && this.state === 'airborne') {
      const pads = [...this.pads.values()];
      if (pads.every((p) => p.settled)) this.finish(pads);
    }
  }

  checkTimeouts() {
    if (this.state !== 'airborne') return;
    const pads = [...this.pads.values()];
    const fallen = pads.filter((p) => p.fall);
    if (fallen.length < 2 && this.now - this.throwStart > this.o.pairWindowMs) {
      this.onEvent({ type: 'incomplete', key: fallen[0]?.key });
      this.cancel();
    } else if (this.now - this.throwStart > this.o.settleTimeoutMs) {
      this.onEvent({ type: 'timeout' });
      this.cancel();
    }
  }

  finish(pads) {
    const faces = pads.map((p) => p.settled.face);
    const result = resultOf(faces);
    this.onEvent({
      type: 'result',
      result,
      faces: Object.fromEntries(pads.map((p) => [p.key, p.settled.face])),
      episode: this.buildEpisode(pads),
    });
    this.cancel();
  }

  // Orientation tracks for the replay. Integrated orientation drifts on sparse samples,
  // so each track is bent towards the measured landing orientation during the flight.
  buildEpisode(pads) {
    const start = Math.min(...pads.map((p) => p.fall.start)) - this.o.replayLeadMs;
    const end = Math.max(...pads.map((p) => p.settled.t));
    const tracks = {};
    for (const pad of pads) {
      const samples = pad.buffer.filter((s) => s.t >= start && s.t <= end && s.q);
      if (!samples.length) continue;
      const last = samples[samples.length - 1];
      const fix = qFromUnitVectors(qRotate(last.q, pad.settled.up), WORLD_UP);
      const { start: fallStart, end: fallEnd } = pad.fall;
      tracks[pad.key] = {
        fall: { start: fallStart, end: fallEnd },
        face: pad.settled.face,
        samples: samples.map((s) => {
          const k = Math.min(Math.max((s.t - fallStart) / Math.max(fallEnd - fallStart + 150, 1), 0), 1);
          return { t: s.t, q: qNormalize(qMul(qSlerp(qIdentity(), fix, k), s.q)) };
        }),
      };
    }
    return { start, end, tracks };
  }

  cancel() {
    this.state = 'idle';
    this.throwStart = null;
    for (const pad of this.pads.values()) pad.reset();
  }

  orientation(key) {
    return this.pads.get(key)?.q ?? null;
  }

  isCalibrated(key) {
    return this.pads.get(key)?.calibrated ?? false;
  }
}
