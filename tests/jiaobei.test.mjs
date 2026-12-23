import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ThrowJudge, FACE, RESULT, faceOf, resultOf, inShell } from '../web/lib/jiaobei.js';
import { qFromUnitVectors, qRotate, qMul, qFromRotationVector, qConj } from '../web/lib/quat.js';

const close = (a, b, eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('quat: unit-vector rotation, including opposite vectors', () => {
  assert.ok(close(qRotate(qFromUnitVectors([0, 0, 1], [0, 1, 0]), [0, 0, 1]), [0, 1, 0]));
  assert.ok(close(qRotate(qFromUnitVectors([0, 0, 1], [0, 0, -1]), [0, 0, 1]), [0, 0, -1]));
  const q = qMul(qFromRotationVector([0, Math.PI / 2, 0]), qConj(qFromRotationVector([0, Math.PI / 2, 0])));
  assert.ok(close(q, [1, 0, 0, 0]));
});

test('faces and results', () => {
  assert.equal(faceOf([0, 0, 1]), FACE.FLAT);
  assert.equal(faceOf([0.1, 0, -0.99]), FACE.ROUND);
  assert.equal(faceOf([1, 0, 0.2]), FACE.EDGE);
  assert.equal(resultOf([FACE.FLAT, FACE.ROUND]), RESULT.SHENG);
  assert.equal(resultOf([FACE.FLAT, FACE.FLAT]), RESULT.XIAO);
  assert.equal(resultOf([FACE.ROUND, FACE.ROUND]), RESULT.YIN);
  assert.equal(resultOf([FACE.EDGE, FACE.ROUND]), RESULT.LI);
});

// Real recording from the X8: at ~5.2 s both blocks were tossed onto a bed; L landed
// button side up, R flipped over. Before and after, they were only picked up and moved.
test('real recording: one throw, judged 圣杯', () => {
  const rec = JSON.parse(readFileSync(new URL('./fixtures/x8-throw-sheng.json', import.meta.url)));
  const sides = Object.fromEntries(rec.meta.devices.map((d) => [d.index, d.side]));
  const events = [];
  const judge = new ThrowJudge({ onEvent: (e) => events.push(e) });
  judge.setPads(['L', 'R']);
  for (const r of rec.samples) judge.push(sides[r[1]], r[0], [r[2], r[3], r[4]], [r[5], r[6], r[7]]);

  const kinds = events.map((e) => e.type);
  assert.deepEqual(kinds.filter((k) => k !== 'calibrated'), ['airborne', 'result']);
  assert.ok(judge.ready, 'both pads calibrated from their resting periods');
  const result = events.find((e) => e.type === 'result');
  assert.equal(result.result, RESULT.SHENG);
  assert.deepEqual(result.faces, { L: FACE.FLAT, R: FACE.ROUND });

  // Replay tracks end in the measured landing orientation.
  for (const [key, face] of Object.entries(result.faces)) {
    const track = result.episode.tracks[key];
    assert.ok(track.samples.length > 10, `${key} has a track`);
    const q = track.samples[track.samples.length - 1].q;
    const flatNormal = qRotate(q, [0, 0, 1]); // device +Z = flat side, in world (Y up)
    assert.equal(flatNormal[1] > 0.5 ? FACE.FLAT : FACE.ROUND, face);
  }
});

test('in the printed shell the same throw lands with the faces swapped', () => {
  const rec = JSON.parse(readFileSync(new URL('./fixtures/x8-throw-sheng.json', import.meta.url)));
  const sides = Object.fromEntries(rec.meta.devices.map((d) => [d.index, d.side]));
  const results = [];
  const judge = new ThrowJudge({ onEvent: (e) => e.type === 'result' && results.push(e) });
  judge.setPads(['L', 'R']);
  for (const r of rec.samples) judge.push(sides[r[1]], r[0], inShell([r[2], r[3], r[4]]), inShell([r[5], r[6], r[7]]));
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].faces, { L: FACE.ROUND, R: FACE.FLAT });
  for (const [key, face] of Object.entries(results[0].faces)) {
    const { q } = results[0].episode.tracks[key].samples.at(-1);
    assert.equal(qRotate(q, [0, 0, 1])[1] > 0.5 ? FACE.FLAT : FACE.ROUND, face);
  }
});

test('gyro bias is estimated while resting', () => {
  const judge = new ThrowJudge();
  judge.setPads(['L', 'R']);
  for (let t = 0; t <= 1000; t += 13) judge.push('L', t, [0, 0, 1.04], [3 + (t % 2), -19, -0.5]);
  const pad = judge.pads.get('L');
  assert.ok(pad.calibrated);
  assert.ok(Math.abs(pad.bias[1] + 19) < 0.01);
  assert.ok(Math.abs(pad.accScale - 1 / 1.04) < 1e-6);
});

test('潮汕福德正神签: 27 ordered combinations plus 竖杯', async () => {
  const { QIAN, qianFor } = await import('../web/lib/qian.js');
  assert.equal(QIAN.length, 28);
  const kinds = ['sheng', 'xiao', 'yin'];
  const seen = new Set();
  for (const a of kinds) for (const b of kinds) for (const c of kinds) {
    const q = qianFor([a, b, c]);
    assert.ok(q && q.index <= 27, `${a} ${b} ${c}`);
    seen.add(q.index);
  }
  assert.equal(seen.size, 27);
  assert.equal(qianFor(['sheng', 'sheng', 'sheng']).number, '一');
  assert.equal(qianFor(['sheng', 'sheng', 'yin']).title, '王安石小登科');
  assert.equal(qianFor(['yin', 'yin', 'xiao']).number, '廿七');
  assert.equal(qianFor(['sheng', 'li', 'yin']).number, '廿八');
  assert.equal(qianFor(['sheng', 'xiao']), null);
  for (const q of QIAN) assert.equal(q.poem.length, 2);
});
