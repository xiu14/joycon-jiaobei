// Synthetic Joy-Con for exercising the page without hardware (probe.html?fake).
// Implements the subset of HIDDevice the probe uses.
import { NINTENDO_VID, PID, SUBCMD, ACC_G_PER_LSB, GYRO_DPS_PER_LSB } from './joycon.js';

const G = 1 / ACC_G_PER_LSB;
const DPS = 1 / GYRO_DPS_PER_LSB;
const CYCLE_MS = 3000;

// One throw every 3 s: rest, wind-up, spinning flight, impact, rest flipped.
function sampleAt(t, startUp) {
  const c = ((t % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
  const up = startUp ? 1 : -1;
  if (c < 1000) return [0, 0, up * G, 0, 0, 0];
  if (c < 1200) return [2.5 * G, 0, up * G, 0, 900 * DPS, 0];
  if (c < 1600) return [0.05 * G, 0, 0.05 * G, 0, 1800 * DPS, 300 * DPS];
  if (c < 1630) return [0, 0, -up * 6 * G, 0, 400 * DPS, 0];
  return [0, 0, -up * G, 0, 0, 0];
}

const toInt16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v + (Math.random() - 0.5) * 40)));

export class FakeJoyCon extends EventTarget {
  constructor(side) {
    super();
    this.side = side;
    this.vendorId = NINTENDO_VID;
    this.productId = side === 'L' ? PID.L : PID.R;
    this.productName = `Fake Joy-Con (${side})`;
    this.collections = [];
    this.opened = false;
    this.timer = 0;
    this.t0 = performance.now() + (side === 'R' ? 120 : 0);
  }

  async open() {
    this.opened = true;
    this.interval = setInterval(() => this.tick(), 15);
  }

  async close() {
    clearInterval(this.interval);
    this.opened = false;
  }

  async sendReport(reportId, data) {
    if (data[9] === SUBCMD.DEVICE_INFO) {
      const kind = this.side === 'L' ? 1 : 2;
      setTimeout(() => this.reply(SUBCMD.DEVICE_INFO, [4, 7, kind, 2, 0xfa, 0xce, 0, 0, 0, kind]), 20);
    }
  }

  tick() {
    const view = new DataView(new ArrayBuffer(48));
    this.timer = (this.timer + 3) & 0xff;
    view.setUint8(0, this.timer);
    view.setUint8(1, 0x80);
    const t = performance.now() - this.t0;
    for (let i = 0; i < 3; i++) {
      sampleAt(t - (2 - i) * 5, this.side === 'L').forEach((v, k) => {
        view.setInt16(12 + i * 12 + k * 2, toInt16(v), true);
      });
    }
    this.emit(0x30, view);
  }

  reply(subcmd, payload) {
    const view = new DataView(new ArrayBuffer(49));
    view.setUint8(12, 0x82);
    view.setUint8(13, subcmd);
    payload.forEach((b, i) => view.setUint8(14 + i, b));
    this.emit(0x21, view);
  }

  emit(reportId, data) {
    const event = new Event('inputreport');
    event.reportId = reportId;
    event.data = data;
    this.dispatchEvent(event);
  }
}
