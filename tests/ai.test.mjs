import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBase, createStreamParser, qianMessages, aiReady } from '../web/lib/ai.js';
import { qianFor } from '../web/lib/qian.js';

test('base URL normalisation', () => {
  assert.equal(normalizeBase(' https://api.example.com/v1/ '), 'https://api.example.com/v1');
  assert.equal(normalizeBase('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1');
  assert.equal(normalizeBase('https://api.example.com/v1/models'), 'https://api.example.com/v1');
  assert.equal(normalizeBase('https://open.example.cn/api/paas/v4'), 'https://open.example.cn/api/paas/v4');
});

test('SSE stream parsing accumulates deltas and ignores noise', () => {
  const seen = [];
  const parser = createStreamParser((t) => seen.push(t));
  parser.line(': keep-alive');
  parser.line('data: {"choices":[{"delta":{"role":"assistant"}}]}');
  parser.line('data: {"choices":[{"delta":{"content":"**典故**"}}]}');
  parser.line('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}');
  parser.line('data: {"choices":[{"delta":{"content":"\\n郭子仪"}}]}');
  parser.line('data: [DONE]');
  assert.equal(parser.finish(), '**典故**\n郭子仪');
  assert.deepEqual(seen, ['**典故**', '**典故**\n郭子仪']);
});

test('a non-streaming JSON body still yields the answer', () => {
  const parser = createStreamParser(() => {});
  parser.line('{"choices":[{"message":{"content":"整体平顺"}}]}');
  assert.equal(parser.finish(), '整体平顺');
});

test('prompt carries the 签 and the question', () => {
  const q = qianFor(['yin', 'sheng', 'sheng']);
  const [system, user] = qianMessages(q, '阴杯、圣杯、圣杯', '  要不要换工作 ');
  assert.equal(system.role, 'system');
  assert.match(user.content, /第二十签，中吉，签名「苏小妹答诗」/);
  assert.match(user.content, /三次掷筊：阴杯、圣杯、圣杯/);
  assert.match(user.content, /签诗：夫妇有意两相求/);
  assert.match(user.content, /我的问题：要不要换工作/);
  assert.match(qianMessages(q, '', ' ')[1].content, /没有具体问题/);
  assert.equal(aiReady({ url: 'x', key: 'y', model: '' }), false);
});
