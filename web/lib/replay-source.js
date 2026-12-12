// Plays a probe recording (meta.columns tMs, dev, ax..gz) back in real time through the
// same callbacks as the native source. For developing the game without hardware:
// game.html?replay=<url of a recording>.

export async function connectReplay(url, { onPads, onSample, onEnd }) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`读取录制失败：HTTP ${res.status}`);
  const rec = await res.json();
  const col = Object.fromEntries(rec.meta.columns.map((name, i) => [name, i]));
  const id = (index) => 1000 + index;
  onPads(rec.meta.devices.map((d) => ({
    id: id(d.index), side: d.side, name: `回放 ${d.side}`,
    gyroLimitDps: d.gyroLimitDps, accLimitG: d.accLimitG,
  })));
  const rows = [...rec.samples].sort((a, b) => a[col.tMs] - b[col.tMs]);
  const start = performance.now();
  let i = 0;
  const timer = setInterval(() => {
    const elapsed = performance.now() - start;
    while (i < rows.length && rows[i][col.tMs] <= elapsed) {
      const r = rows[i++];
      onSample(
        id(r[col.dev]),
        start + r[col.tMs],
        [r[col.ax], r[col.ay], r[col.az]],
        [r[col.gx], r[col.gy], r[col.gz]],
        r[col.sensorMs] ?? null,
        null,
      );
    }
    if (i >= rows.length) {
      clearInterval(timer);
      onEnd?.();
    }
  }, 16);
}
