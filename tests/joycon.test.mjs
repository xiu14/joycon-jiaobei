import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInputReport, parseDeviceInfo, subcommandPayload, sideFromProductId, SUBCMD,
} from '../web/lib/joycon.js';

test('0x30 report: three IMU frames at offset 12, little-endian int16', () => {
  const buf = new ArrayBuffer(48);
  const view = new DataView(buf);
  view.setUint8(0, 0x42); // timer
  view.setUint8(1, 0x8e); // battery 8 (full), charging bits
  for (let frame = 0; frame < 3; frame++) {
    for (let axis = 0; axis < 6; axis++) {
      view.setInt16(12 + frame * 12 + axis * 2, (frame + 1) * 100 * (axis % 2 ? -1 : 1) + axis, true);
    }
  }
  const r = parseInputReport(0x30, view);
  assert.equal(r.type, 'full');
  assert.equal(r.timer, 0x42);
  assert.equal(r.battery, 8);
  assert.deepEqual(r.samples[0], [100, -99, 102, -97, 104, -95]);
  assert.deepEqual(r.samples[2], [300, -299, 302, -297, 304, -295]);
});

test('0x30 report honours DataView byteOffset', () => {
  const buf = new ArrayBuffer(52);
  const view = new DataView(buf, 4, 48);
  view.setInt16(12, -4096, true);
  assert.equal(parseInputReport(0x30, view).samples[0][0], -4096);
});

test('0x21 reply and device info', () => {
  const view = new DataView(new ArrayBuffer(49));
  view.setUint8(12, 0x82);
  view.setUint8(13, SUBCMD.DEVICE_INFO);
  [0x04, 0x07, 0x02, 0x02, 0x98, 0xb6, 0xe9, 0x01, 0x02, 0x03].forEach((b, i) => view.setUint8(14 + i, b));
  const r = parseInputReport(0x21, view);
  assert.equal(r.type, 'reply');
  assert.equal(r.subcmd, SUBCMD.DEVICE_INFO);
  assert.deepEqual(parseDeviceInfo(r.payload), { firmware: '4.7', kind: 'R', mac: '98:b6:e9:01:02:03' });
});

test('subcommand payload: counter, neutral rumble, id, args', () => {
  const p = subcommandPayload(SUBCMD.SET_REPORT_MODE, [0x30]);
  assert.equal(p.length, 11);
  assert.ok(p[0] <= 0x0f);
  assert.deepEqual([...p.slice(1, 9)], [0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40]);
  assert.equal(p[9], 0x03);
  assert.equal(p[10], 0x30);
  const next = subcommandPayload(SUBCMD.ENABLE_IMU, [1]);
  assert.equal(next[0], (p[0] + 1) & 0x0f);
});

test('side from product id', () => {
  assert.equal(sideFromProductId(0x2006), 'L');
  assert.equal(sideFromProductId(0x2007), 'R');
  assert.equal(sideFromProductId(0x1234), '?');
});
