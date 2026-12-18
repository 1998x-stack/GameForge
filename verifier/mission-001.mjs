// Host-only assertions. The browser receives input cases, never expected outcomes.
import assert from 'node:assert/strict';
const cases = [
  ['open', 80, 60, 200, 60],
  ['dodge', 80, 60, 200, 60],
  ['wall', 180, 240, 320, 240],
  ['edge', 550, 250, 610, 250],
  ['death', 80, 60, 120, 60],
  ['range', 80, 60, 261, 60],
  ['inclusive', 80, 60, 260, 60],
];
export function inputs() {
  return cases.map(([name, x, y, px, py], i) => ({
    seed: 31 + i,
    x,
    y,
    px,
    py,
    ticks: name === 'range' ? 1 : name === 'death' ? 12 : 136,
    attackAt: name === 'death' ? 5 : 0,
    moveDown: name === 'dodge',
  }));
}
export function assess(traces) {
  const checks = [];
  if (!Array.isArray(traces) || traces.length !== cases.length) throw Error('Missing mission observations');
  for (const [i, [name, x, y]] of cases.entries()) {
    const trace = traces[i];
    assert.ok(Array.isArray(trace) && trace.length === inputs()[i].ticks);
    for (const frame of trace) {
      assert.ok(Array.isArray(frame) && frame.length === 6 && frame.every(Number.isSafeInteger));
      const [cx, cy, state, hp, hits, kills] = frame;
      assert.ok(
        cx >= 8 &&
          cx <= 632 &&
          cy >= 8 &&
          cy <= 472 &&
          state >= 0 &&
          state <= 4 &&
          hp >= 0 &&
          hp <= 100 &&
          hits >= 0 &&
          kills >= 0,
      );
      assert.ok(
        ![
          [240, 170, 35, 140],
          [400, 70, 100, 35],
          [400, 345, 100, 35],
        ].some(([wx, wy, w, h]) => cx + 8 > wx && cx - 8 < wx + w && cy + 8 > wy && cy - 8 < wy + h),
      );
    }
    if (name === 'range') {
      assert.equal(trace[0][2], 0);
      checks.push(name);
      continue;
    }
    const warning = name === 'death' ? 4 : 45;
    for (const frame of trace.slice(0, warning)) assert.deepEqual(frame, [x, y, 1, 100, 0, 0]);
    if (name === 'death') {
      for (const frame of trace.slice(4)) assert.deepEqual(frame.slice(2), [4, 100, 0, 1]);
      checks.push(name);
      continue;
    }
    const stop = name === 'wall' ? 232 : name === 'edge' ? 632 : x + 180;
    const duration = Math.ceil((stop - x) / 6);
    for (let t = 1; t <= duration; t++) {
      const [cx, cy, state, hp, hits] = trace[44 + t];
      assert.equal(cx, Math.min(stop, x + 6 * t));
      assert.equal(cy, y);
      assert.equal(state, t === duration ? 3 : 2);
      const contact = ['open', 'edge', 'inclusive'].includes(name) && cx >= cases[i][3] - 18;
      assert.equal(hits, Number(contact));
      assert.equal(hp, contact ? 85 : 100);
    }
    const start = 44 + duration;
    for (const frame of trace.slice(start, start + 60)) assert.deepEqual(frame, trace[start]);
    assert.equal(trace[start + 60][2], 0);
    checks.push(name);
  }
  return checks;
}
