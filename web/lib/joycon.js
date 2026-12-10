// Joy-Con (Switch 1) HID protocol helpers.
// Reference: https://github.com/dekuNukem/Nintendo_Switch_Reverse_Engineering

export const NINTENDO_VID = 0x057e;
export const PID = { L: 0x2006, R: 0x2007, PRO: 0x2009 };

export const SUBCMD = {
  DEVICE_INFO: 0x02,
  SET_REPORT_MODE: 0x03,
  SPI_READ: 0x10,
  SET_PLAYER_LIGHTS: 0x30,
  ENABLE_IMU: 0x40,
  ENABLE_VIBRATION: 0x48,
};

// Output report 0x01 = rumble data + subcommand.
export const OUTPUT_REPORT_SUBCMD = 0x01;

const NEUTRAL_RUMBLE = [0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40];

// Default IMU scale (LSM6DS3 at ±8 g / ±2000 dps) used until factory
// calibration is read from SPI flash. Raw values are signed 16-bit.
export const ACC_G_PER_LSB = 1 / 4096;
export const GYRO_DPS_PER_LSB = 0.07;
export const RAW_SATURATION = 32000;

let packetCounter = 0;

// Payload for device.sendReport(OUTPUT_REPORT_SUBCMD, payload); the report ID
// itself is not part of the payload in WebHID.
export function subcommandPayload(id, args = []) {
  const data = new Uint8Array(10 + args.length);
  data[0] = packetCounter++ & 0x0f;
  data.set(NEUTRAL_RUMBLE, 1);
  data[9] = id;
  data.set(args, 10);
  return data;
}

// Parse an input report. `view` is the DataView WebHID hands over, which
// excludes the report ID byte, so offsets are one less than in the docs.
export function parseInputReport(reportId, view) {
  if (reportId === 0x30 && view.byteLength >= 48) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const o = 12 + i * 12;
      samples.push([
        view.getInt16(o, true), view.getInt16(o + 2, true), view.getInt16(o + 4, true),
        view.getInt16(o + 6, true), view.getInt16(o + 8, true), view.getInt16(o + 10, true),
      ]);
    }
    return {
      type: 'full',
      timer: view.getUint8(0),
      battery: view.getUint8(1) >> 4,
      buttons: [view.getUint8(2), view.getUint8(3), view.getUint8(4)],
      samples,
    };
  }
  if (reportId === 0x21 && view.byteLength >= 14) {
    return {
      type: 'reply',
      timer: view.getUint8(0),
      ack: view.getUint8(12),
      subcmd: view.getUint8(13),
      payload: new Uint8Array(view.buffer, view.byteOffset + 14, view.byteLength - 14),
    };
  }
  if (reportId === 0x3f) return { type: 'simple' };
  return { type: 'other', reportId, length: view.byteLength };
}

// Reply payload of SUBCMD.DEVICE_INFO.
export function parseDeviceInfo(payload) {
  const kind = { 1: 'L', 2: 'R', 3: 'Pro' }[payload[2]] ?? `type ${payload[2]}`;
  const mac = Array.from(payload.slice(4, 10), (b) => b.toString(16).padStart(2, '0')).join(':');
  return { firmware: `${payload[0]}.${payload[1]}`, kind, mac };
}

export function sideFromProductId(productId) {
  if (productId === PID.L) return 'L';
  if (productId === PID.R) return 'R';
  if (productId === PID.PRO) return 'Pro';
  return '?';
}
