import {
  NINTENDO_VID, SUBCMD, OUTPUT_REPORT_SUBCMD, ACC_G_PER_LSB, GYRO_DPS_PER_LSB, RAW_SATURATION,
  subcommandPayload, parseInputReport, parseDeviceInfo, sideFromProductId,
} from './lib/joycon.js';

const $ = (id) => document.getElementById(id);
const hex = (n, width = 2) => n.toString(16).padStart(width, '0');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// `|| 0` turns -0 into 0 so a resting sensor does not show "-0.00".
const num = (v, digits = 2) => (Number(v.toFixed(digits)) || 0).toFixed(digits).padStart(digits ? 6 : 5);

const HISTORY_MS = 3000;
const CHART_MAX_G = 4;
const CHART_MAX_DPS = 2400;
const FREE_FALL_G = 0.3;
const FREE_FALL_MIN_MS = 50;
const MAX_RECORD_MS = 60000;
const COLUMNS = ['tMs', 'dev', 'timer', 'sub', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'];

const joycons = new Map(); // HIDDevice -> state
let nextIndex = 0;
let recording = null;

// Log on the page (newest first) and mirror to the dev server.
function log(msg, extra) {
  const line = `[${(performance.now() / 1000).toFixed(2)}s] ${msg}`;
  const box = $('log');
  box.textContent = `${line}\n${box.textContent}`.slice(0, 20000);
  fetch('/api/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(extra === undefined ? { msg } : { msg, extra }),
  }).catch(() => {});
}

function describeCollections(device) {
  const ids = (reports) => reports.map((r) => hex(r.reportId)).join(',') || '-';
  return device.collections.map((c) =>
    `usage ${hex(c.usagePage, 4)}:${hex(c.usage, 4)} in[${ids(c.inputReports)}] ` +
    `out[${ids(c.outputReports)}] feat[${ids(c.featureReports)}]`).join(' | ');
}

async function requestDevices(filters) {
  wakeLock();
  if (!('hid' in navigator)) {
    log('这个浏览器没有 navigator.hid，请用 Chrome 打开');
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
    for (const device of devices) await attach(device);
  } catch (e) {
    log(`requestDevice 出错：${e.name} ${e.message}`);
  }
}

async function attach(device) {
  const known = joycons.get(device);
  if (known?.connected) {
    log(`${known.label} 已经连着了`);
    return;
  }
  if (known) {
    known.card.remove();
    joycons.delete(device);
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
  const index = nextIndex++;
  const side = sideFromProductId(device.productId);
  const state = {
    device, index, side, label: `#${index + 1} ${side}`,
    seen: {}, reports: 0, rateWindow: 0, rate: 0, battery: null,
    last: null, history: [], satGyro: 0, satAcc: 0, info: null, connected: true,
  };
  device.addEventListener('inputreport', (e) => onReport(state, e));
  joycons.set(device, state);
  createCard(state);
  log(`${state.label} 已打开，等 1.5 秒看有没有 IMU 数据`);
  await sleep(1500);
  if (state.reports > 0) {
    log(`${state.label} 已经在发 0x30 报告（系统驱动开好的），只发一条查询指令`);
    await sendSteps(state, [[SUBCMD.DEVICE_INFO, []]]);
  } else {
    log(`${state.label} 没收到 0x30 报告，收到过：${JSON.stringify(state.seen)}，发送初始化指令`);
    await initImu(state);
  }
}

async function sendSteps(state, steps) {
  for (const [id, args] of steps) {
    try {
      await state.device.sendReport(OUTPUT_REPORT_SUBCMD, subcommandPayload(id, args));
      log(`→ ${state.label} 发送 0x${hex(id)}`);
    } catch (e) {
      log(`✗ ${state.label} 发送 0x${hex(id)} 失败：${e.name} ${e.message}`);
    }
    await sleep(80);
  }
}

function initImu(state) {
  const leds = (1 << Math.min(state.index + 1, 4)) - 1; // #1 亮 1 格，#2 亮 2 格
  return sendSteps(state, [
    [SUBCMD.DEVICE_INFO, []],
    [SUBCMD.SET_REPORT_MODE, [0x30]],
    [SUBCMD.ENABLE_IMU, [0x01]],
    [SUBCMD.SET_PLAYER_LIGHTS, [leds]],
  ]);
}

function onReport(state, event) {
  const { reportId, data } = event;
  if (!state.seen[reportId]) {
    log(`${state.label} 首次收到报告 0x${hex(reportId)}（${data.byteLength} 字节）`);
  }
  state.seen[reportId] = (state.seen[reportId] || 0) + 1;
  const report = parseInputReport(reportId, data);
  if (report.type === 'full') {
    handleFull(state, report);
  } else if (report.type === 'reply') {
    const ok = (report.ack & 0x80) !== 0;
    log(`${state.label} 回复 0x${hex(report.subcmd)}：${ok ? 'ACK' : 'NACK'} 0x${hex(report.ack)}`);
    if (ok && report.subcmd === SUBCMD.DEVICE_INFO) {
      state.info = parseDeviceInfo(report.payload);
      log(`${state.label} 设备信息`, state.info);
    }
  }
}

function isSaturated(a, b, c) {
  return Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) >= RAW_SATURATION;
}

function handleFull(state, report) {
  const now = performance.now();
  state.reports++;
  state.rateWindow++;
  state.battery = report.battery;
  report.samples.forEach((s, i) => {
    const t = now - (2 - i) * 5; // three samples, 5 ms apart, the last one is newest
    const a = Math.hypot(s[0], s[1], s[2]) * ACC_G_PER_LSB;
    const w = Math.hypot(s[3], s[4], s[5]) * GYRO_DPS_PER_LSB;
    if (isSaturated(s[3], s[4], s[5])) state.satGyro++;
    if (isSaturated(s[0], s[1], s[2])) state.satAcc++;
    state.history.push([t, a, w]);
    if (recording) {
      recording.samples.push([+(t - recording.start).toFixed(1), state.index, report.timer, i, ...s]);
    }
  });
  state.last = report.samples[2];
  const cutoff = now - HISTORY_MS;
  while (state.history.length && state.history[0][0] < cutoff) state.history.shift();
}

function createCard(state) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="row"><strong class="title"></strong><span class="badge"></span></div>
    <pre class="nums">还没有 IMU 数据</pre>
    <canvas width="600" height="150"></canvas>
    <div class="legend"><span class="la">|a| 加速度 0–${CHART_MAX_G} g</span><span class="lw">|ω| 角速度 0–${CHART_MAX_DPS} °/s</span></div>
    <button class="secondary re">重新初始化</button>`;
  card.querySelector('.title').textContent = `${state.label} · ${state.device.productName}`;
  card.querySelector('.re').addEventListener('click', () => initImu(state));
  $('cards').append(card);
  state.card = card;
  state.ctx = card.querySelector('canvas').getContext('2d');
}

function dominantAxis(ag) {
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(ag[i]) > Math.abs(ag[k])) k = i;
  return `${ag[k] >= 0 ? '+' : '-'}${'XYZ'[k]}`;
}

function updateNums(state) {
  state.card.querySelector('.badge').textContent = state.connected
    ? `${state.rate} 包/秒 · 电量 ${state.battery ?? '?'}/8`
    : '已断开';
  const s = state.last;
  if (!s) return;
  const ag = s.slice(0, 3).map((v) => v * ACC_G_PER_LSB);
  const wd = s.slice(3).map((v) => v * GYRO_DPS_PER_LSB);
  const aMag = Math.hypot(...ag);
  const wMag = Math.hypot(...wd);
  const still = Math.abs(aMag - 1) < 0.15 && wMag < 30;
  state.card.querySelector('.nums').textContent =
    `加速度(g)   x${num(ag[0])} y${num(ag[1])} z${num(ag[2])}  |a| ${aMag.toFixed(2)}\n` +
    `角速度(°/s) x${num(wd[0], 0)} y${num(wd[1], 0)} z${num(wd[2], 0)}  |ω| ${wMag.toFixed(0)}\n` +
    `重力方向 ${still ? dominantAxis(ag) : '（在动）'}  爆表 陀螺仪 ${state.satGyro} · 加速度 ${state.satAcc}`;
}

function drawChart(state, now) {
  const ctx = state.ctx;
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
    state.history.forEach((row, i) => {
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
  for (const state of joycons.values()) {
    drawChart(state, now);
    if (textDue) updateNums(state);
  }
  if (recording && textDue) {
    $('recInfo').textContent = `录制中 ${((now - recording.start) / 1000).toFixed(1)} 秒，${recording.samples.length} 个采样`;
  }
  requestAnimationFrame(frame);
}

function startRecording() {
  if (!joycons.size) {
    log('先连上手柄再录');
    return;
  }
  wakeLock();
  recording = { start: performance.now(), wall: new Date().toISOString(), samples: [] };
  recording.timer = setTimeout(stopRecording, MAX_RECORD_MS);
  for (const state of joycons.values()) {
    state.satGyro = 0;
    state.satAcc = 0;
  }
  $('rec').textContent = '停止并上传';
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
      const a = Math.hypot(r[4], r[5], r[6]) * ACC_G_PER_LSB;
      const w = Math.hypot(r[7], r[8], r[9]) * GYRO_DPS_PER_LSB;
      peakA = Math.max(peakA, a);
      peakW = Math.max(peakW, w);
      if (isSaturated(r[7], r[8], r[9])) satG++;
      if (isSaturated(r[4], r[5], r[6])) satA++;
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
      peakAccG: +peakA.toFixed(2), peakGyroDps: Math.round(peakW),
      gyroSaturated: satG, accSaturated: satA, freeFallMs: falls,
    };
    data.push(item);
    lines.push(
      `#${dev.index + 1} ${dev.side}：${item.samples} 个采样（约 ${item.rateHz} 个/秒）\n` +
      `  最大加速度 ${item.peakAccG} g，最大角速度 ${item.peakGyroDps} °/s\n` +
      `  爆表：陀螺仪 ${satG} 次，加速度 ${satA} 次\n` +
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
  const devices = [...joycons.values()].map((s) => ({
    index: s.index, side: s.side, productName: s.device.productName, info: s.info,
  }));
  const summary = summarize(rec.samples, devices);
  $('summary').textContent = summary.text;
  const body = {
    meta: {
      created: rec.wall,
      durationMs: Math.round(performance.now() - rec.start),
      note: $('note').value,
      userAgent: navigator.userAgent,
      accGPerLsb: ACC_G_PER_LSB,
      gyroDpsPerLsb: GYRO_DPS_PER_LSB,
      columns: COLUMNS,
      devices,
    },
    summary: summary.data,
    samples: rec.samples,
  };
  try {
    const res = await fetch('/api/rec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { name } = await res.json();
    $('recInfo').textContent = `已上传 ${name}（${rec.samples.length} 个采样）`;
    log(`录制已上传 ${name}`, summary.data);
  } catch (e) {
    $('recInfo').textContent = `上传失败：${e.message}`;
    log(`录制上传失败：${e.message}`);
  }
}

let screenLock = null;
async function wakeLock() {
  if (screenLock || !('wakeLock' in navigator)) return;
  try {
    screenLock = await navigator.wakeLock.request('screen');
    screenLock.addEventListener('release', () => { screenLock = null; });
  } catch {
    // Not critical: the screen may just turn off on its own.
  }
}

$('add').addEventListener('click', () => requestDevices([{ vendorId: NINTENDO_VID }]));
$('addAny').addEventListener('click', () => requestDevices([]));
$('rec').addEventListener('click', () => (recording ? stopRecording() : startRecording()));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && joycons.size) wakeLock();
});

$('env').textContent = `安全上下文 ${isSecureContext ? '有' : '没有'} · WebHID ${'hid' in navigator ? '有' : '没有'}`;
log('页面加载', { ua: navigator.userAgent, secure: isSecureContext, hid: 'hid' in navigator });

if ('hid' in navigator) {
  navigator.hid.addEventListener('connect', (e) => {
    log(`系统通知设备接入：${e.device.productName}`);
    if (joycons.has(e.device)) attach(e.device);
  });
  navigator.hid.addEventListener('disconnect', (e) => {
    const state = joycons.get(e.device);
    if (state) {
      state.connected = false;
      log(`${state.label} 断开了`);
    }
  });
  navigator.hid.getDevices().then(async (list) => {
    log(`getDevices 返回 ${list.length} 个已授权设备`);
    for (const device of list) await attach(device);
  });
}

if (new URLSearchParams(location.search).has('fake')) {
  const { FakeJoyCon } = await import('./lib/fake-joycon.js');
  log('假手柄模式：用模拟数据代替真 Joy-Con');
  attach(new FakeJoyCon('L'));
  attach(new FakeJoyCon('R'));
}

setInterval(() => {
  for (const state of joycons.values()) {
    state.rate = state.rateWindow;
    state.rateWindow = 0;
  }
}, 1000);
requestAnimationFrame(frame);
