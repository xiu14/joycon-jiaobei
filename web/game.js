import * as THREE from './vendor/three.js';
import { ThrowJudge, RESULT_TEXT, FACE, inShell } from './lib/jiaobei.js';
import { connectNative } from './lib/native-source.js';
import { connectReplay } from './lib/replay-source.js';
import { qianFor } from './lib/qian.js';
import {
  loadAiConfig, saveAiConfig, aiReady, listModels, qianMessages, interpretQian,
} from './lib/ai.js';

const native = window.JoyConNative ?? null;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

const SIDES = ['L', 'R'];
const FACE_TEXT = { flat: '平面朝上', round: '凸面朝上', edge: '立着' };
const ROUND_KEY = 'jiaobei-round';
const ROUND_SIZE = 3;
const SHELL_KEY = 'jiaobei-shell';
localStorage.removeItem('jiaobei-history'); // 0.2.0 kept a flat list
const SLOW_REPLAY_SPEED = 0.45; // 「再看一遍」
const LAND_TAIL_MS = 400; // the automatic replay stops this long after the later landing
const PICKUP_GRACE_MS = 1200; // blocks still wobble on a mattress right after landing
const REPLAY_HOLD_MS = 500;
const PICKUP_DPS = 80;

// ---------------------------------------------------------------- state

const sideById = new Map();
const connected = new Set();
let mode = 'live'; // live | airborne | replay | result
let lastResult = null;
let replay = null;
let flash = null; // temporary prompt {text, until}
let resultAt = 0;
let qianTimer = null;
let shownQian = null;
let asking = null; // token of the AI request in flight
let shelled = localStorage.getItem(SHELL_KEY) === '1'; // Joy-Cons are inside the printed shells

function log(msg) {
  native?.log(msg);
}

const judge = new ThrowJudge({ onEvent });

function onEvent(e) {
  switch (e.type) {
    case 'calibrated':
      log(`${e.key} 校准完成`);
      break;
    case 'airborne':
      mode = 'airborne';
      hideResult();
      hideQian();
      asking = null;
      break;
    case 'incomplete':
      mode = 'live';
      flashPrompt('只扔出了一只，两只要一起扔');
      log('只扔出了一只');
      break;
    case 'timeout':
      mode = 'live';
      flashPrompt('没等到两只都停稳，再扔一次');
      log('等落地超时');
      break;
    case 'result':
      log(`结果 ${e.result} ${JSON.stringify(e.faces)}`);
      lastResult = e;
      resultAt = performance.now();
      addToRound(e.result);
      showResult(e);
      startReplay(e, 1);
      {
        // Third throw of the round: draw the 签 once the replay has played.
        const round = loadRound();
        if (round.results.length === ROUND_SIZE) {
          clearTimeout(qianTimer);
          qianTimer = setTimeout(() => showQian(qianFor(round.results)), replay.duration);
        }
      }
      $('replayBtn').disabled = false;
      break;
    default:
  }
  updateUi();
}

function onPads(list) {
  sideById.clear();
  connected.clear();
  for (const info of list) {
    if (!SIDES.includes(info.side)) continue;
    sideById.set(info.id, info.side);
    connected.add(info.side);
  }
  judge.setPads(SIDES.filter((s) => connected.has(s)));
  log(`手柄：${[...connected].join('、') || '无'}`);
  updateUi();
}

function onSample(id, t, a, g) {
  const side = sideById.get(id);
  if (!side) return;
  if (shelled) judge.push(side, t, inShell(a), inShell(g));
  else judge.push(side, t, a, g);
}

// ---------------------------------------------------------------- 3D scene

const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color('#17110f');
scene.fog = new THREE.Fog('#17110f', 1.6, 3.2);
const camera = new THREE.PerspectiveCamera(44, 1, 0.01, 10);
// Three-quarter view from the thrower's right, so the arc reads as an arc.
camera.position.set(0.27, 0.53, 0.73);
camera.lookAt(0.025, 0.05, 0.24);

scene.add(new THREE.HemisphereLight('#fff1e0', '#3a2418', 1.1));
const sun = new THREE.DirectionalLight('#ffffff', 1.6);
sun.position.set(0.6, 1.4, 0.9);
scene.add(sun);

const floor = new THREE.Mesh(
  new THREE.CircleGeometry(1.6, 72),
  new THREE.MeshStandardMaterial({ color: '#3b2a22', roughness: 0.95 }),
);
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const BLOCK_SCALE = 0.055;
const BLOCK_THICKNESS = 0.42;
const BLOCK_DEPTH = BLOCK_THICKNESS * BLOCK_SCALE;

// A 筊 block: a crescent, flat on one side (+Z, the Joy-Con's button side) and domed on
// the other. Built as two grids over the crescent that meet at its rim.
function crescentGeometry(segU = 48, segV = 10) {
  const R = 1;
  const dx = 0.5;
  const r = 0.85;
  const xh = (R * R - r * r + dx * dx) / (2 * dx);
  const yh = Math.sqrt(R * R - xh * xh);
  const outerFrom = Math.atan2(yh, xh);
  const innerFrom = Math.atan2(yh, xh - dx);
  const centerX = 0.62;
  const point = (u, v) => {
    const a = outerFrom + u * (2 * Math.PI - 2 * outerFrom);
    const b = innerFrom + u * (2 * Math.PI - 2 * innerFrom);
    const ix = dx + Math.cos(b) * r;
    const iy = Math.sin(b) * r;
    return [ix + (Math.cos(a) * R - ix) * v + centerX, iy + (Math.sin(a) * R - iy) * v];
  };
  const positions = [];
  const indices = [];
  const cols = segV + 1;
  const addFace = (depth, flip) => {
    const base = positions.length / 3;
    for (let i = 0; i <= segU; i++) {
      for (let j = 0; j <= segV; j++) {
        const u = i / segU;
        const v = j / segV;
        const [x, y] = point(u, v);
        positions.push(x, y, depth(u, v));
      }
    }
    for (let i = 0; i < segU; i++) {
      for (let j = 0; j < segV; j++) {
        const a = base + i * cols + j;
        const b = a + cols;
        const c = b + 1;
        const d = a + 1;
        if (flip) indices.push(a, c, b, a, d, c);
        else indices.push(a, b, c, a, c, d);
      }
    }
  };
  addFace(() => 0, true); // flat side, normal +Z
  const flatCount = indices.length;
  addFace((u, v) => -BLOCK_THICKNESS * Math.sin(Math.PI * v) * Math.sin(Math.PI * u) ** 0.5, false);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.addGroup(0, flatCount, 0);
  geometry.addGroup(flatCount, indices.length - flatCount, 1);
  geometry.computeVertexNormals();
  return geometry;
}

const blockGeometry = crescentGeometry();
const flatMaterial = new THREE.MeshStandardMaterial({ color: '#cf5a3f', roughness: 0.7 });
const roundMaterial = new THREE.MeshStandardMaterial({ color: '#8e2a1b', roughness: 0.35, metalness: 0.05 });

const blocks = {};
const REST_X = { L: -0.1, R: 0.1 };
for (const side of SIDES) {
  const mesh = new THREE.Mesh(blockGeometry, [flatMaterial, roundMaterial]);
  mesh.scale.setScalar(BLOCK_SCALE);
  mesh.position.set(REST_X[side], BLOCK_DEPTH, 0.22);
  scene.add(mesh);
  blocks[side] = { mesh };
}

const toThree = (q) => new THREE.Quaternion(q[1], q[2], q[3], q[0]);
const FLAT_NORMAL = new THREE.Vector3(0, 0, 1);

// Height of the block's origin above the floor for a given orientation, so it rests on
// whichever side is down.
function restHeight(quaternion) {
  const up = FLAT_NORMAL.clone().applyQuaternion(quaternion).y;
  return 0.003 + BLOCK_DEPTH * Math.max(0, up) + 0.035 * (1 - Math.abs(up));
}

function resize() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
}

// ---------------------------------------------------------------- replay

// Deterministic jitter per throw so "再看一遍" looks the same.
function jitter(seed, k) {
  const x = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Plays the throw back. Right after a result it runs at normal speed and stops shortly
// after landing; 「再看一遍」 plays it in slow motion.
function startReplay(event, speed) {
  const { episode } = event;
  const seed = Math.round(episode.start);
  replay = { event, speed, startedAt: performance.now(), plans: {} };
  for (const side of SIDES) {
    const track = episode.tracks[side];
    if (!track) continue;
    const s = side === 'L' ? -1 : 1;
    const flightMs = track.fall.end - track.fall.start;
    const last = toThree(track.samples[track.samples.length - 1].q);
    replay.plans[side] = {
      track,
      hand: new THREE.Vector3(s * 0.05, 0.24, 0.62),
      land: new THREE.Vector3(s * (0.07 + 0.06 * jitter(seed, s)), restHeight(last), 0.16 + 0.08 * jitter(seed, s + 2)),
      landAt: track.fall.end + 80,
      peak: 0.1 + Math.min(flightMs, 600) / 1000 * 0.6,
    };
  }
  const lastLanding = Math.max(...Object.values(replay.plans).map((plan) => plan.landAt));
  const end = Math.min(episode.end, lastLanding + LAND_TAIL_MS);
  replay.duration = (end - episode.start) / speed + REPLAY_HOLD_MS;
  mode = 'replay';
  updateUi();
}

function trackQuaternion(samples, t) {
  if (t <= samples[0].t) return toThree(samples[0].q);
  const lastSample = samples[samples.length - 1];
  if (t >= lastSample.t) return toThree(lastSample.q);
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const k = (t - a.t) / (b.t - a.t || 1);
  return toThree(a.q).slerp(toThree(b.q), k);
}

function replayPosition(plan, t, quaternion) {
  const { fall } = plan.track;
  if (t < fall.start) {
    // Wind-up: the hand lifts and pushes forward just before letting go.
    const k = Math.max(0, 1 - (fall.start - t) / 300);
    const ease = k * k;
    return plan.hand.clone().add(new THREE.Vector3(0, 0.05 * ease, -0.06 * ease));
  }
  const from = plan.hand.clone().add(new THREE.Vector3(0, 0.05, -0.06));
  if (t < plan.landAt) {
    const u = (t - fall.start) / (plan.landAt - fall.start);
    const pos = from.lerp(plan.land, u);
    pos.y = from.y + (plan.land.y - from.y) * u + plan.peak * 4 * u * (1 - u);
    return pos;
  }
  return new THREE.Vector3(plan.land.x, restHeight(quaternion), plan.land.z);
}

function renderReplay(now) {
  const elapsed = now - replay.startedAt;
  const t = replay.event.episode.start + elapsed * replay.speed;
  for (const side of SIDES) {
    const plan = replay.plans[side];
    if (!plan) continue;
    const block = blocks[side];
    const q = trackQuaternion(plan.track.samples, t);
    block.mesh.quaternion.copy(q);
    const pos = replayPosition(plan, t, q);
    block.mesh.position.copy(pos);
  }
  if (elapsed >= replay.duration) {
    mode = 'result';
    updateUi();
  }
}

// ---------------------------------------------------------------- live view

function renderLive() {
  for (const side of SIDES) {
    const q = judge.orientation(side);
    const block = blocks[side];
    block.mesh.visible = connected.has(side);
    if (!q) continue;
    const quaternion = toThree(q);
    block.mesh.quaternion.copy(quaternion);
    block.mesh.position.set(REST_X[side], restHeight(quaternion) + (mode === 'airborne' ? 0.08 : 0), 0.22);
  }
}

function pickedUp() {
  return SIDES.some((side) => {
    const last = judge.pads.get(side)?.buffer.at(-1);
    return last && Math.hypot(last.g[0], last.g[1], last.g[2]) > PICKUP_DPS;
  });
}

function frame(now) {
  resize();
  if (mode === 'replay') renderReplay(now);
  if (mode === 'replay' || mode === 'result') {
    if (now - resultAt > PICKUP_GRACE_MS && pickedUp()) {
      mode = 'live';
      hideResult();
      updateUi();
    }
  } else {
    renderLive();
  }
  if (flash && now > flash.until) {
    flash = null;
    updateUi();
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- UI

function flashPrompt(text) {
  flash = { text, until: performance.now() + 3500 };
}

function showResult(event) {
  const info = RESULT_TEXT[event.result];
  $('resultName').textContent = info.name;
  $('resultName').className = `name ${event.result}`;
  $('resultNote').textContent = `${info.note} · L ${FACE_TEXT[event.faces.L]}，R ${FACE_TEXT[event.faces.R]}`;
  $('result').classList.add('show');
}

function hideResult() {
  $('result').classList.remove('show');
}

function promptText() {
  if (flash) return flash.text;
  if (!native && !params.has('replay')) return '请在「Joy-Con 掷筊」App 里打开这个页面';
  const missing = SIDES.filter((s) => !connected.has(s));
  if (missing.length === 2) return '在系统蓝牙里连上两只 Joy-Con（L 和 R）';
  if (missing.length) return `还差 ${missing[0]} 手柄，在系统蓝牙里连上它`;
  if (mode === 'airborne') return '掷出！';
  if (mode === 'replay' && replay.speed < 1) return '慢动作回放…';
  if (mode === 'replay' || mode === 'result') return '再拿起两只 Joy-Con，就能开始下一次';
  if (!judge.ready) return '两只 Joy-Con 平放别动，正在校准…';
  return '拿起两只 Joy-Con，默念你的问题，一起扔到床上';
}

// The bottom shows one round of three throws; the fourth throw starts a new round.
function loadRound() {
  try {
    const round = JSON.parse(localStorage.getItem(ROUND_KEY));
    if (round && Number.isInteger(round.number) && Array.isArray(round.results)) return round;
  } catch {
    // fall through to a fresh round
  }
  return { number: 1, results: [] };
}

function addToRound(result) {
  let round = loadRound();
  if (round.results.length >= ROUND_SIZE) {
    round = { number: round.number + 1, results: [] };
    $('question').value = '';
  }
  round.results.push(result);
  localStorage.setItem(ROUND_KEY, JSON.stringify(round));
}

function renderRound() {
  const round = loadRound();
  $('roundLabel').textContent = `第 ${round.number} 回合`;
  $('roundSlots').replaceChildren(...Array.from({ length: ROUND_SIZE }, (_, i) => {
    const slot = document.createElement('span');
    const result = round.results[i];
    slot.className = result ? `slot ${result}` : 'slot empty';
    slot.textContent = result ? RESULT_TEXT[result].name : `第 ${i + 1} 次`;
    return slot;
  }));
  const qian = qianFor(round.results);
  const summary = $('roundSummary');
  summary.className = qian ? qian.tone : '';
  summary.textContent = qian
    ? `第${qian.number}签${qian.index === 1 ? '（三圣杯）' : ''} · ${qian.title} · ${qian.rating}　点开看签诗`
    : '';
}

// ---------------------------------------------------------------- 签

function showQian(qian) {
  clearTimeout(qianTimer);
  if (!qian) return;
  hideResult();
  $('qianNumber').textContent = `第${qian.number}签`;
  $('qianRating').textContent = qian.rating;
  $('qianRating').className = `rating ${qian.tone}`;
  $('qianTitle').textContent = qian.title;
  $('qianOrder').textContent = qian.index === 28 ? '三次中有立杯' : [...qian.order].map((c) => `${c}杯`).join(' · ');
  $('qianPoem').replaceChildren(...qian.poem.map((line) => {
    const div = document.createElement('div');
    div.textContent = line;
    return div;
  }));
  $('qianMeaning').textContent = qian.meaning;
  shownQian = qian;
  renderAiAnswer();
  $('qian').hidden = false;
  $('ask').hidden = false;
}

function hideQian() {
  clearTimeout(qianTimer);
  shownQian = null;
  $('qian').hidden = true;
  $('ask').hidden = true;
}

$('qianClose').addEventListener('click', hideQian);

// ---------------------------------------------------------------- AI 解签

// Minimal rendering for the model's answer: paragraphs per line, **bold**, leading #s dropped.
function renderAnswer(text) {
  return text.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).filter(Boolean).map((line) => {
    const p = document.createElement('p');
    line.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        p.append(strong);
      } else if (part) {
        p.append(part.replace(/\*\*/g, ''));
      }
    });
    return p;
  });
}

function renderAiAnswer() {
  const { ai } = loadRound();
  const box = $('qianAi');
  $('qian').classList.toggle('has-ai', Boolean(ai));
  box.hidden = !ai;
  if (!ai) return;
  const question = document.createElement('div');
  question.className = 'question';
  question.textContent = `问：${ai.question.trim() || '（没有具体问题，看整体）'}`;
  const body = [];
  if (ai.error) {
    const p = document.createElement('p');
    p.className = 'error';
    p.textContent = ai.error;
    body.push(p);
  } else if (!ai.answer) {
    const p = document.createElement('p');
    p.textContent = '正在解签…';
    body.push(p);
  } else {
    body.push(...renderAnswer(ai.answer));
  }
  box.replaceChildren(question, ...body);
}

// Answers belong to the round they were asked in; a new round starts without one.
function setRoundAi(roundNumber, ai) {
  const round = loadRound();
  if (round.number !== roundNumber || round.results.length !== ROUND_SIZE) return;
  round.ai = ai;
  localStorage.setItem(ROUND_KEY, JSON.stringify(round));
  if (!shownQian) return;
  const card = $('qian');
  const nearBottom = card.scrollHeight - card.scrollTop - card.clientHeight < 40;
  renderAiAnswer();
  if (nearBottom) card.scrollTop = card.scrollHeight;
}

async function askQian(event) {
  event.preventDefault();
  if (!shownQian || asking) return;
  const config = loadAiConfig();
  if (!aiReady(config)) {
    openAiSettings('先填好接口地址、Key 和模型，保存后再点解签');
    return;
  }
  const round = loadRound();
  const question = $('question').value;
  const throws = round.results.map((r) => RESULT_TEXT[r].name).join('、');
  const token = {};
  asking = token;
  $('askBtn').disabled = true;
  $('question').blur();
  setRoundAi(round.number, { question, answer: '' });
  try {
    await interpretQian(config, qianMessages(shownQian, throws, question), (text) => {
      if (asking === token) setRoundAi(round.number, { question, answer: text });
    });
  } catch (err) {
    if (asking === token) setRoundAi(round.number, { question, answer: '', error: err.message });
    log(`AI 解签失败：${err.message}`);
  } finally {
    if (asking === token) asking = null;
    $('askBtn').disabled = false;
  }
}

$('ask').addEventListener('submit', askQian);

function setAiStatus(text, error = false) {
  $('aiStatus').textContent = text;
  $('aiStatus').classList.toggle('error', error);
}

function openAiSettings(status = '') {
  const config = loadAiConfig();
  $('aiUrl').value = config.url;
  $('aiKey').value = config.key;
  $('aiKey').type = 'password';
  $('aiKeyToggle').textContent = '显示';
  $('aiModel').value = config.model;
  $('aiModelList').hidden = true;
  setAiStatus(status, Boolean(status));
  $('aiSheet').hidden = false;
}

function closeAiSettings() {
  $('aiSheet').hidden = true;
}

$('aiSettingsBtn').addEventListener('click', () => openAiSettings());
$('aiCancel').addEventListener('click', closeAiSettings);
$('aiSheet').addEventListener('click', (e) => {
  if (e.target === $('aiSheet')) closeAiSettings();
});
$('aiKeyToggle').addEventListener('click', () => {
  const show = $('aiKey').type === 'password';
  $('aiKey').type = show ? 'text' : 'password';
  $('aiKeyToggle').textContent = show ? '隐藏' : '显示';
});
$('aiFetch').addEventListener('click', async () => {
  const config = { url: $('aiUrl').value.trim(), key: $('aiKey').value.trim() };
  if (!config.url || !config.key) {
    setAiStatus('先填接口地址和 Key', true);
    return;
  }
  $('aiFetch').disabled = true;
  setAiStatus('正在拉取模型…');
  try {
    const models = await listModels(config);
    if (!models.length) throw new Error('接口没有列出模型，可以直接填写模型名');
    const select = $('aiModelList');
    const current = $('aiModel').value.trim();
    const placeholder = new Option(`选择模型（共 ${models.length} 个）`, '');
    select.replaceChildren(placeholder, ...models.map((m) => new Option(m, m, false, m === current)));
    select.hidden = false;
    setAiStatus(`拉取到 ${models.length} 个模型`);
  } catch (err) {
    setAiStatus(err.message, true);
  } finally {
    $('aiFetch').disabled = false;
  }
});
$('aiModelList').addEventListener('change', () => {
  if ($('aiModelList').value) $('aiModel').value = $('aiModelList').value;
});
$('aiForm').addEventListener('submit', (e) => {
  e.preventDefault();
  saveAiConfig({ url: $('aiUrl').value.trim(), key: $('aiKey').value.trim(), model: $('aiModel').value.trim() });
  closeAiSettings();
  flashPrompt(aiReady(loadAiConfig()) ? 'AI 解签设置已保存' : '已保存，但接口地址、Key、模型还没填全');
  updateUi();
});
$('roundSummary').addEventListener('click', () => showQian(qianFor(loadRound().results)));

function updateUi() {
  for (const side of SIDES) {
    const chip = $(`chip${side}`);
    chip.classList.toggle('ready', connected.has(side) && judge.isCalibrated(side));
    chip.classList.toggle('calibrating', connected.has(side) && !judge.isCalibrated(side));
  }
  $('prompt').textContent = promptText();
  $('shellBtn').setAttribute('aria-checked', String(shelled));
  renderRound();
}

function setMenu(open) {
  $('menu').hidden = !open;
  $('menuBtn').setAttribute('aria-expanded', String(open));
}
$('menuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  setMenu($('menu').hidden);
});
$('menu').addEventListener('click', (e) => {
  if (e.target.closest('.menu-item')) setMenu(false);
  e.stopPropagation();
});
document.addEventListener('click', () => setMenu(false));

$('replayBtn').addEventListener('click', () => {
  if (lastResult && mode !== 'airborne') {
    resultAt = performance.now();
    showResult(lastResult);
    startReplay(lastResult, SLOW_REPLAY_SPEED);
  }
});
$('shellBtn').addEventListener('click', () => {
  shelled = !shelled;
  localStorage.setItem(SHELL_KEY, shelled ? '1' : '0');
  // Everything tracked so far is in the other frame: start the pads over.
  judge.setPads([]);
  judge.setPads(SIDES.filter((s) => connected.has(s)));
  mode = 'live';
  hideResult();
  flashPrompt(shelled ? '已按筊杯外壳判定：底盖朝上算平面' : '已按裸手柄判定：按键朝上算平面');
  log(`外壳：${shelled ? '已装' : '未装'}`);
  updateUi();
});
$('clearBtn').addEventListener('click', () => {
  localStorage.removeItem(ROUND_KEY);
  hideQian();
  updateUi();
});

// ---------------------------------------------------------------- start

if (native) {
  $('checkUpdate').hidden = false;
  $('releases').hidden = false;
  $('checkUpdate').addEventListener('click', () => native.checkUpdate());
  $('releases').addEventListener('click', () => native.openReleases());
  const version = JSON.parse(native.appVersion());
  $('menuVersion').textContent = `版本 ${version.name}`;
  $('menuVersion').hidden = false;
  connectNative(native, { onPads, onSample });
} else if (params.has('replay')) {
  $('modeTag').hidden = false;
  $('modeTag').textContent = '回放录制文件';
  connectReplay(params.get('replay'), { onPads, onSample, onEnd: () => log('录制回放结束') })
    .catch((e) => flashPrompt(e.message));
}

window.addEventListener('resize', resize);
updateUi();
requestAnimationFrame(frame);

// Exposed for debugging over WebView DevTools.
window.jiaobei = { judge, FACE, get mode() { return mode; } };
