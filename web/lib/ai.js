// AI 解签 over an OpenAI-compatible API (GET {base}/models, POST {base}/chat/completions).
// Inside the app requests go through JoyConNative.http (native, so no CORS); in a desktop
// browser they fall back to fetch(). The config (URL, key, model) stays in this device's
// localStorage.

const CONFIG_KEY = 'jiaobei-ai';

export function loadAiConfig() {
  try {
    const c = JSON.parse(localStorage.getItem(CONFIG_KEY));
    if (c && typeof c === 'object') return { url: c.url ?? '', key: c.key ?? '', model: c.model ?? '' };
  } catch {
    // fall through
  }
  return { url: '', key: '', model: '' };
}

export function saveAiConfig(config) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

export const aiReady = (c) => Boolean(c.url && c.key && c.model);

/** Accepts a base URL, or a full .../chat/completions or .../models URL. */
export function normalizeBase(url) {
  return url.trim().replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '').replace(/\/+$/, '');
}

// ---------------------------------------------------------------- transport

const native = typeof window !== 'undefined' ? window.JoyConNative ?? null : null;
const pending = new Map(); // id -> {onLine, resolve}
let nextId = 0;

if (native) {
  window.JoyConNativeEvents = Object.assign(window.JoyConNativeEvents ?? {}, {
    onHttpLine(id, line) {
      pending.get(id)?.onLine(line);
    },
    onHttpEnd(id, status, body) {
      const p = pending.get(id);
      pending.delete(id);
      p?.resolve({ status, body });
    },
  });
}

/** Resolves to {status, body}; with onLine, a 2xx body arrives line by line instead. */
function request(method, url, headers, body = '', onLine = null) {
  if (native) {
    return new Promise((resolve) => {
      const id = `ai-${nextId++}`;
      pending.set(id, { onLine: onLine ?? (() => {}), resolve });
      native.http(id, method, url, JSON.stringify(headers), body, Boolean(onLine));
    });
  }
  return fetchRequest(method, url, headers, body, onLine);
}

async function fetchRequest(method, url, headers, body, onLine) {
  let res;
  try {
    res = await fetch(url, { method, headers, body: body || undefined });
  } catch (e) {
    return { status: 0, body: e.message };
  }
  if (!onLine || !res.ok || !res.body) return { status: res.status, body: await res.text() };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.trim()) onLine(line.replace(/\r$/, ''));
  }
  if (rest.trim()) onLine(rest);
  return { status: res.status, body: '' };
}

function describeError({ status, body }) {
  if (status === 0) return `连不上接口：${body}`;
  let detail = body.slice(0, 200);
  try {
    const j = JSON.parse(body);
    detail = j.error?.message ?? j.message ?? detail;
  } catch {
    // not JSON
  }
  const hint = status === 404 ? '（地址可能少了 /v1）' : status === 401 || status === 403 ? '（Key 不对或没有权限）' : '';
  return `接口返回 ${status}${hint}：${detail}`;
}

// ---------------------------------------------------------------- API

const authHeaders = (c) => ({ Authorization: `Bearer ${c.key.trim()}` });

/** Model ids the endpoint lists, sorted. */
export async function listModels(config) {
  const res = await request('GET', `${normalizeBase(config.url)}/models`, authHeaders(config));
  if (res.status < 200 || res.status >= 300) throw new Error(describeError(res));
  let json;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new Error('模型列表不是 JSON，检查一下接口地址');
  }
  const list = Array.isArray(json) ? json : json.data ?? json.models ?? [];
  return [...new Set(list.map((m) => (typeof m === 'string' ? m : m.id ?? m.name)).filter(Boolean))].sort();
}

/** Pulls the text out of SSE "data:" lines; a plain JSON body (no streaming) also works. */
export function createStreamParser(onText) {
  let raw = '';
  let text = '';
  return {
    line(line) {
      raw += `${line}\n`;
      const m = line.match(/^data:\s*(.*)$/);
      if (!m || m[1] === '[DONE]') return;
      try {
        const delta = JSON.parse(m[1]).choices?.[0]?.delta?.content;
        if (delta) {
          text += delta;
          onText(text);
        }
      } catch {
        // keep-alive or partial line
      }
    },
    finish() {
      if (!text && raw.trim()) {
        try {
          const content = JSON.parse(raw).choices?.[0]?.message?.content;
          if (content) {
            text = content;
            onText(text);
          }
        } catch {
          // nothing usable
        }
      }
      return text;
    },
  };
}

const SYSTEM_PROMPT = `你是潮汕福德正神签的解签师傅。求签人连掷三次筊杯抽到一支签，请根据签文和他的问题，用通俗的现代汉语解签。
要求：
1. 分三段，小标题依次为「典故」「签意」「解答」，小标题单独一行，用 **粗体**。
2. 典故：一两句话讲清签名说的是谁、什么故事。
3. 签意：把四句签诗翻成白话，点出吉凶等级的意思。
4. 解答：结合签意、原有解释和他的问题，给出具体的判断和可行的建议。没有具体问题就讲整体运势。
5. 语气温和实在，不故弄玄虚，不吓唬人；下签也要给出能做的事。
6. 全文不超过 350 字，不要在结尾加免责声明。`;

export function qianMessages(qian, throws, question) {
  const user = [
    `签：第${qian.number}签，${qian.rating}，签名「${qian.title}」`,
    `三次掷筊：${throws}`,
    `签诗：${qian.poem.join('')}`,
    `原有解释：${qian.meaning}`,
    `我的问题：${question.trim() || '没有具体问题，请整体解一下。'}`,
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** Streams the answer; onText gets the whole text so far. Resolves to the final text. */
export async function interpretQian(config, messages, onText) {
  const parser = createStreamParser(onText);
  const res = await request(
    'POST',
    `${normalizeBase(config.url)}/chat/completions`,
    { ...authHeaders(config), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    JSON.stringify({ model: config.model, messages, stream: true }),
    (line) => parser.line(line),
  );
  if (res.status < 200 || res.status >= 300) throw new Error(describeError(res));
  const text = parser.finish();
  if (!text) throw new Error('接口没有返回内容，换个模型试试');
  return text;
}
