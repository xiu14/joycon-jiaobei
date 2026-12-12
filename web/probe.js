// Sensor probe. Two sources feed the same pads:
//  - native: inside the Android app, window.JoyConNative (Android input-device sensors)
//  - hid:    in a desktop browser, WebHID talking the Joy-Con protocol directly
// Samples are stored in physical units: acceleration in g, angular rate in °/s.
import {
  NINTENDO_VID, SUBCMD, OUTPUT_REPORT_SUBCMD, ACC_G_PER_LSB, GYRO_DPS_PER_LSB,
  subcommandPayload, parseInputReport, parseDeviceInfo, sideFromProductId,
} from './lib/joycon.js';

const native = window.JoyConNative ?? null;

const $ = (id) => document.getElementById(id);
const hex = (n, width = 2) => n.toString(16).padStart(width, '0');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// `|| 0` turns -0 into 0 so a resting sensor does not show "-0.00".
const num = (v, digits = 2) => (Number(v.toFixed(digits)) || 0).toFixed(digits).padStart(digits ? 6 : 5);
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;

const STANDARD_GRAVITY = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;
const HISTORY_MS = 3000;
const CHART_MAX_G = 4;
const CHART_MAX_DPS = 2400;
const FREE_FALL_G = 0.3;
const FREE_FALL_MIN_MS = 50;
const SATURATION_RATIO = 0.98;
const MAX_RECORD_MS = 60000;
// sensorMs: the controller's own timestamp (native source only), for checking timing later.
const COLUMNS = ['tMs', 'dev', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'sensorMs'];
const HID_GYRO_LIMIT_DPS = 32767 * GYRO_DPS_PER_LSB;
const HID_ACC_LIMIT_G = 32767 * ACC_G_PER_LSB;

const pads = new Map(); // key -> pad
let nextIndex = 0;
let recording = null;

// ---------------------------------------------------------------- logging

function log(msg, extra) {
  const line = `[${(performance.now() / 1000).toFixed(2)}s] ${msg}`;
  const box = $('log');
  box.textContent = `${line}\n${box.textContent}`.slice(0, 20000);
  if (native) {
    native.log(extra === undefined ? msg : `${msg} ${JSON.stringify(extra)}`);
    return;
  }
  fetch('/api/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(extra === undefined ? { msg } : { msg, extra }),
  }).catch(() => {});
}

// ---------------------------------------------------------------- pads

function createPad({ key, side, name, source, gyroLimitDps, accLimitG }) {
  const index = nextIndex++;
  const pad = {
    key, index, side, name, source, label: `#${index + 1} ${side}`,
    gyroLimitDps, accLimitG, connected: true,
    rate: 0, rateWindow: 0, history: [], last: null, satGyro: 0, satAcc: 0,
    battery: null, info: null, rumble: null,
  };
  pads.set(key, pad);
  createCard(pad);
  return pad;
}

function ingest(pad, t, a, g, sensorMs = null) {
  pad.rateWindow++;
  const aMag = Math.hypot(a[0], a[1], a[2]);
  const wMag = Math.hypot(g[0], g[1], g[2]);
  if (Math.max(Math.abs(g[0]), Math.abs(g[1]), Math.abs(g[2])) >= pad.gyroLimitDps * SATURATION_RATIO) pad.satGyro++;
  if (Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])) >= pad.accLimitG * SATURATION_RATIO) pad.satAcc++;
  pad.history.push([t, aMag, wMag]);
  pad.last = [a[0], a[1], a[2], g[0], g[1], g[2]];
  if (recording) {
    recording.samples.push([
      round(t - recording.start, 1), pad.index,
      round(a[0], 4), round(a[1], 4), round(a[2], 4),
      round(g[0], 2), round(g[1], 2), round(g[2], 2),
      sensorMs === null ? null : round(sensorMs, 3),
    ]);
  }
  const cutoff = t - HISTORY_MS;
  while (pad.history.length && pad.history[0][0] < cutoff) pad.history.shift();
}

// ---------------------------------------------------------------- native source (Android app)

function syncNativePads(list) {
  const present = new Set();
  for (const info of list) {
    const key = `native-${info.id}`;
    present.add(key);
    let pad = pads.get(key);
    if (!pad) {
      // Android's input-device sensors deliver m/s² and rad/s (SensorInputMapper converts the
      // kernel's g and °/s), but Sensor.maximumRange still reports the kernel ranges (7 g, 2299 °/s).
      pad = createPad({
        key, side: info.side, name: info.name, source: 'native',
        gyroLimitDps: info.gyroMaxRange > 50 ? info.gyroMaxRange : info.gyroMaxRange * RAD_TO_DEG,
        accLimitG: info.accMaxRange < 20 ? info.accMaxRange : info.accMaxRange / STANDARD_GRAVITY,
      });
      Object.assign(pad, { nativeId: info.id, nativeInfo: info, clockOffset: null, lastSensorMs: null, restChecked: false });
      if (info.hasRumble) pad.rumble = (ms) => native.rumble(info.id, ms);
      log(`${pad.label} 接入：${info.name}`, info);
    } else if (!pad.connected) {
      pad.connected = true;
      log(`${pad.label} 重新接入`);
    }
  }
  for (const pad of pads.values()) {
    if (pad.source === 'native' && pad.connected && !present.has(pad.key)) {
      pad.connected = false;
      log(`${pad.label} 断开了`);
    }
  }
}

// Sensor timestamps come from the controller's own clock (hid-nintendo spreads the three
// samples of each Bluetooth report across the gap since the previous one), not from
// elapsedRealtime. Map them onto performance.now() with the smallest observed delay,
// which keeps the controller's spacing and never moves a sample into the future.
function sensorToPageTime(pad, sensorMs, arrivedAt) {
  if (pad.lastSensorMs !== null && sensorMs < pad.lastSensorMs - 1000) pad.clockOffset = null; // clock reset
  pad.lastSensorMs = sensorMs;
  const offset = arrivedAt - sensorMs;
  if (pad.clockOffset === null || offset < pad.clockOffset) pad.clockOffset = offset;
  return sensorMs + pad.clockOffset;
}

function logRestGravity(pad, a, g) {
  if (pad.restChecked) return;
  if (Math.hypot(g[0], g[1], g[2]) > 5) return;
  pad.restChecked = true;
  log(`${pad.label} 静止时 |a|=${Math.hypot(a[0], a[1], a[2]).toFixed(3)} g（应接近 1）`);
}

window.JoyConNativeEvents = {
  onPads(list) {
    syncNativePads(list);
  },
  onBatch(batch) {
    const now = performance.now();
    for (const p of batch.pads) {
      const pad = pads.get(`native-${p.id}`);
      if (!pad) continue;
      pad.eventCounts = { acc: p.acc, gyro: p.gyro };
      for (const s of p.s) {
        const sensorMs = s[0] / 1e6;
        const a = [s[1] / STANDARD_GRAVITY, s[2] / STANDARD_GRAVITY, s[3] / STANDARD_GRAVITY];
        const g = [s[4] * RAD_TO_DEG, s[5] * RAD_TO_DEG, s[6] * RAD_TO_DEG];
        logRestGravity(pad, a, g);
        ingest(pad, sensorToPageTime(pad, sensorMs, now), a, g, sensorMs);
      }
    }
  },
};

// ---------------------------------------------------------------- WebHID source (desktop browser)

function describeCollections(device) {
  const ids = (reports) => reports.map((r) => hex(r.reportId)).join(',') || '-';
  return device.collections.map((c) =>
    `usage ${hex(c.usagePage, 4)}:${hex(c.usage, 4)} in[${ids(c.inputReports)}] ` +
    `out[${ids(c.outputReports)}] feat[${ids(c.featureReports)}]`).join(' | ');
}

async function requestDevices(filters) {
  wakeLock();
  if (!('hid' in navigator)) {
    log('这个浏览器没有 navigator.hid，请用电脑上的 Chrome 打开');
    return;
  }
  try {
    const t0 = performance.now();
    const devices = await navigator.hid.requestDevice({ filters });
    const ms = Math.round(performance.now() - t0);
    log(`requestDevice 返回 ${devices.length} 个设备（用时 ${ms} ms）`);
    if (!devices.length && ms < 300) {
      log('选择框好像没弹出来就返回了，可能是系统没给 Chrome 开 HID 访问权限');
    }
    for (const device of devices) await attachHid(device);
  } catch (e) {
    log(`requestDevice 出错：${e.name} ${e.message}`);
  }
}

const hidKeys = new WeakMap(); // HIDDevice -> pad key
let hidCounter = 0;

async function attachHid(device) {
  let key = hidKeys.get(device);
  const known = key && pads.get(key);
  if (known?.connected) {
    log(`${known.label} 已经连着了`);
    return;
  }
  log(`设备 ${device.productName || '(无名)'} vid=${hex(device.vendorId, 4)} pid=${hex(device.productId, 4)}`,
    { collections: describeCollections(device) });
  if (device.vendorId !== NINTENDO_VID) {
    log('不是任天堂设备，只记录信息，不连接');
    return;
  }
  try {
    if (!device.opened) await device.open();
  } catch (e) {
    log(`打开设备失败：${e.name} ${e.message}`);
    return;
  }
  let pad = known;
  if (pad) {
    pad.connected = true;
  } else {
    key = `hid-${hidCounter++}`;
    hidKeys.set(device, key);
    pad = createPad({
      key, side: sideFromProductId(device.productId), name: device.productName, source: 'hid',
      gyroLimitDps: HID_GYRO_LIMIT_DPS, accLimitG: HID_ACC_LIMIT_G,
    });
    Object.assign(pad, { device, seen: {}, reports: 0 });
    device.addEventListener('inputreport', (e) => onHidReport(pad, e));
    pad.card.querySelector('.re').hidden = false;
    pad.card.querySelector('.re').addEventListener('click', () => initImu(pad));
  }
  log(`${pad.label} 已打开，等 1.5 秒看有没有 IMU 数据`);
  await sleep(1500);
  if (pad.reports > 0) {
    log(`${pad.label} 已经在发 0x30 报告，只发一条查询指令`);
    await sendSteps(pad, [[SUBCMD.DEVICE_INFO, []]]);
  } else {
    log(`${pad.label} 没收到 0x30 报告，收到过：${JSON.stringify(pad.seen)}，发送初始化指令`);
    await initImu(pad);
  }
}

async function sendSteps(pad, steps) {
  for (const [id, args] of steps) {
    try {
      await pad.device.sendReport(OUTPUT_REPORT_SUBCMD, subcommandPayload(id, args));
      log(`→ ${pad.label} 发送 0x${hex(id)}`);
    } catch (e) {
      log(`✗ ${pad.label} 发送 0x${hex(id)} 失败：${e.name} ${e.message}`);
    }
    await sleep(80);
  }
}

function initImu(pad) {
  const leds = (1 << Math.min(pad.index + 1, 4)) - 1; // #1 亮 1 格，#2 亮 2 格
  return sendSteps(pad, [
    [SUBCMD.DEVICE_INFO, []],
    [SUBCMD.SET_REPORT_MODE, [0x30]],
    [SUBCMD.ENABLE_IMU, [0x01]],
    [SUBCMD.SET_PLAYER_LIGHTS, [leds]],
  ]);
}

function onHidReport(pad, event) {
  const { reportId, data } = event;
  if (!pad.seen[reportId]) log(`${pad.label} 首次收到报告 0x${hex(reportId)}（${data.byteLength} 字节）`);
  pad.seen[reportId] = (pad.seen[reportId] || 0) + 1;
  const report = parseInputReport(reportId, data);
  if (report.type === 'full') {
    const now = performance.now();
    pad.reports++;
    pad.battery = report.battery;
    report.samples.forEach((s, i) => {
      // three samples, 5 ms apart, the last one is newest
      ingest(pad, now - (2 - i) * 5,
        [s[0] * ACC_G_PER_LSB, s[1] * ACC_G_PER_LSB, s[2] * ACC_G_PER_LSB],
        [s[3] * GYRO_DPS_PER_LSB, s[4] * GYRO_DPS_PER_LSB, s[5] * GYRO_DPS_PER_LSB]);
    });
  } else if (report.type === 'reply') {
    const ok = (report.ack & 0x80) !== 0;
    log(`${pad.label} 回复 0x${hex(report.subcmd)}：${ok ? 'ACK' : 'NACK'} 0x${hex(report.ack)}`);
    if (ok && report.subcmd === SUBCMD.DEVICE_INFO) {
      pad.info = parseDeviceInfo(report.payload);
      log(`${pad.label} 设备信息`, pad.info);
    }
  }
}

// ---------------------------------------------------------------- UI

function createCard(pad) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="row"><strong class="title"></strong><span class="badge"></span></div>
    <pre class="nums">还没有数据</pre>
    <canvas width="600" height="150"></canvas>
    <div class="legend"><span class="la">|a| 加速度 0–${CHART_MAX_G} g</span><span class="lw">|ω| 角速度 0–${CHART_MAX_DPS} °/s</span></div>
    <div class="card-actions">
      <button class="secondary re" hidden>重新初始化</button>
      <button class="secondary buzz" hidden>震一下</button>
    </div>`;
  card.querySelector('.title').textContent = `${pad.label} · ${pad.name}`;
  card.querySelector('.buzz').addEventListener('click', () => {
    const ok = pad.rumble?.(200);
    log(`${pad.label} 震动 ${ok ? '已发送' : '失败'}`);
  });
  $('cards').append(card);
  pad.card = card;
  pad.ctx = card.querySelector('canvas').getContext('2d');
}

function dominantAxis(a) {
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(a[i]) > Math.abs(a[k])) k = i;
  return `${a[k] >= 0 ? '+' : '-'}${'XYZ'[k]}`;
}

function updateNums(pad) {
  pad.card.querySelector('.buzz').hidden = !pad.rumble;
  const battery = pad.battery == null ? '' : ` · 电量 ${pad.battery}/8`;
  pad.card.querySelector('.badge').textContent = pad.connected ? `${pad.rate} 采样/秒${battery}` : '已断开';
  const s = pad.last;
  if (!s) return;
  const aMag = Math.hypot(s[0], s[1], s[2]);
  const wMag = Math.hypot(s[3], s[4], s[5]);
  const still = Math.abs(aMag - 1) < 0.15 && wMag < 30;
  pad.card.querySelector('.nums').textContent =
    `加速度(g)   x${num(s[0])} y${num(s[1])} z${num(s[2])}  |a| ${aMag.toFixed(2)}\n` +
    `角速度(°/s) x${num(s[3], 0)} y${num(s[4], 0)} z${num(s[5], 0)}  |ω| ${wMag.toFixed(0)}\n` +
    `重力方向 ${still ? dominantAxis(s) : '（在动）'}  爆表 陀螺仪 ${pad.satGyro} · 加速度 ${pad.satAcc}`;
}

function drawChart(pad, now) {
  const ctx = pad.ctx;
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth = 1;
  const oneG = H - (1 / CHART_MAX_G) * H;
  ctx.beginPath();
  ctx.moveTo(0, oneG);
  ctx.lineTo(W, oneG);
  ctx.stroke();
  const plot = (col, max, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pad.history.forEach((row, i) => {
      const x = W - ((now - row[0]) / HISTORY_MS) * W;
      const y = H - Math.min(row[col] / max, 1) * H;
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  };
  plot(1, CHART_MAX_G, '#e8a33d');
  plot(2, CHART_MAX_DPS, '#5aa9e6');
}

let lastText = 0;
function frame(now) {
  const textDue = now - lastText > 100;
  if (textDue) lastText = now;
  for (const pad of pads.values()) {
    drawChart(pad, now);
    if (textDue) updateNums(pad);
  }
  if (recording && textDue) {
    $('recInfo').textContent = `录制中 ${((now - recording.start) / 1000).toFixed(1)} 秒，${recording.samples.length} 个采样`;
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- recording

function startRecording() {
  if (!pads.size) {
    log('先连上手柄再录');
    return;
  }
  wakeLock();
  recording = { start: performance.now(), wall: new Date().toISOString(), samples: [] };
  recording.timer = setTimeout(stopRecording, MAX_RECORD_MS);
  for (const pad of pads.values()) {
    pad.satGyro = 0;
    pad.satAcc = 0;
  }
  $('rec').textContent = '停止并保存';
  $('rec').classList.add('recording');
  $('summary').textContent = '';
  log('开始录制');
}

function summarize(samples, devices) {
  const data = [];
  const lines = [];
  for (const dev of devices) {
    const rows = samples.filter((r) => r[1] === dev.index);
    if (!rows.length) {
      lines.push(`#${dev.index + 1} ${dev.side}：没有数据`);
      continue;
    }
    let peakA = 0;
    let peakW = 0;
    let satG = 0;
    let satA = 0;
    let fallStart = null;
    const falls = [];
    for (const r of rows) {
      const a = Math.hypot(r[2], r[3], r[4]);
      const w = Math.hypot(r[5], r[6], r[7]);
      peakA = Math.max(peakA, a);
      peakW = Math.max(peakW, w);
      if (Math.max(Math.abs(r[5]), Math.abs(r[6]), Math.abs(r[7])) >= dev.gyroLimitDps * SATURATION_RATIO) satG++;
      if (Math.max(Math.abs(r[2]), Math.abs(r[3]), Math.abs(r[4])) >= dev.accLimitG * SATURATION_RATIO) satA++;
      if (a < FREE_FALL_G) {
        if (fallStart === null) fallStart = r[0];
      } else if (fallStart !== null) {
        const ms = r[0] - fallStart;
        if (ms >= FREE_FALL_MIN_MS) falls.push(Math.round(ms));
        fallStart = null;
      }
    }
    const span = rows[rows.length - 1][0] - rows[0][0];
    const item = {
      index: dev.index, side: dev.side, samples: rows.length,
      rateHz: span > 0 ? Math.round((rows.length - 1) / (span / 1000)) : 0,
      peakAccG: round(peakA, 2), peakGyroDps: Math.round(peakW),
      gyroSaturated: satG, accSaturated: satA, freeFallMs: falls,
    };
    data.push(item);
    lines.push(
      `#${dev.index + 1} ${dev.side}：${item.samples} 个采样（约 ${item.rateHz} 个/秒）\n` +
      `  最大加速度 ${item.peakAccG} g，最大角速度 ${item.peakGyroDps} °/s\n` +
      `  爆表：陀螺仪 ${satG} 次，加速度 ${satA} 次（量程 ${Math.round(dev.gyroLimitDps)} °/s、${round(dev.accLimitG, 1)} g）\n` +
      `  失重（滞空）：${falls.length ? falls.map((ms) => `${ms} ms`).join('、') : '没检测到'}`);
  }
  return { data, text: lines.join('\n') };
}

async function stopRecording() {
  const rec = recording;
  if (!rec) return;
  recording = null;
  clearTimeout(rec.timer);
  $('rec').textContent = '开始录制';
  $('rec').classList.remove('recording');
  const devices = [...pads.values()].map((p) => ({
    index: p.index, side: p.side, name: p.name, source: p.source,
    gyroLimitDps: p.gyroLimitDps, accLimitG: p.accLimitG,
    info: p.info, nativeInfo: p.nativeInfo, eventCounts: p.eventCounts,
  }));
  const summary = summarize(rec.samples, devices);
  $('summary').textContent = summary.text;
  const body = JSON.stringify({
    meta: {
      created: rec.wall,
      durationMs: Math.round(performance.now() - rec.start),
      note: $('note').value,
      userAgent: navigator.userAgent,
      app: native ? JSON.parse(native.appVersion()) : null,
      units: { acc: 'g', gyro: 'deg/s' },
      columns: COLUMNS,
      devices,
    },
    summary: summary.data,
    samples: rec.samples,
  });
  try {
    let where;
    if (native) {
      where = native.saveRecording(body);
    } else {
      const res = await fetch('/api/rec', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      where = (await res.json()).name;
    }
    $('recInfo').textContent = `已保存（${rec.samples.length} 个采样）`;
    log(`录制已保存 ${where}`, summary.data);
  } catch (e) {
    $('recInfo').textContent = `保存失败：${e.message}`;
    log(`录制保存失败：${e.message}`);
  }
}

let screenLock = null;
async function wakeLock() {
  if (native || screenLock || !('wakeLock' in navigator)) return; // the app keeps the screen on itself
  try {
    screenLock = await navigator.wakeLock.request('screen');
    screenLock.addEventListener('release', () => { screenLock = null; });
  } catch {
    // Not critical: the screen may just turn off on its own.
  }
}

// ---------------------------------------------------------------- start

$('rec').addEventListener('click', () => (recording ? stopRecording() : startRecording()));
log('页面加载', { ua: navigator.userAgent, secure: isSecureContext, hid: 'hid' in navigator, native: !!native });

if (native) {
  const version = JSON.parse(native.appVersion());
  $('env').textContent = `App ${version.name}（${version.code}）· 手柄在系统蓝牙里配对后自动出现`;
  $('hidActions').hidden = true;
  $('appActions').hidden = false;
  $('checkUpdate').addEventListener('click', () => native.checkUpdate());
  $('releases').addEventListener('click', () => native.openReleases());
  syncNativePads(JSON.parse(native.pads()));
} else {
  $('env').textContent = `安全上下文 ${isSecureContext ? '有' : '没有'} · WebHID ${'hid' in navigator ? '有' : '没有'}`;
  $('add').addEventListener('click', () => requestDevices([{ vendorId: NINTENDO_VID }]));
  $('addAny').addEventListener('click', () => requestDevices([]));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && pads.size) wakeLock();
  });
  if ('hid' in navigator) {
    navigator.hid.addEventListener('connect', (e) => {
      log(`系统通知设备接入：${e.device.productName}`);
      if (hidKeys.has(e.device)) attachHid(e.device);
    });
    navigator.hid.addEventListener('disconnect', (e) => {
      const pad = pads.get(hidKeys.get(e.device));
      if (pad) {
        pad.connected = false;
        log(`${pad.label} 断开了`);
      }
    });
    navigator.hid.getDevices().then(async (list) => {
      log(`getDevices 返回 ${list.length} 个已授权设备`);
      for (const device of list) await attachHid(device);
    });
  }
  if (new URLSearchParams(location.search).has('fake')) {
    const { FakeJoyCon } = await import('./lib/fake-joycon.js');
    log('假手柄模式：用模拟数据代替真 Joy-Con');
    attachHid(new FakeJoyCon('L'));
    attachHid(new FakeJoyCon('R'));
  }
}

setInterval(() => {
  for (const pad of pads.values()) {
    pad.rate = pad.rateWindow;
    pad.rateWindow = 0;
  }
}, 1000);
requestAnimationFrame(frame);
