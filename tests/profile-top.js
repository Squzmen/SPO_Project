// Summarises a V8 .cpuprofile (from tests/perf.js with PERF_PROFILE): self and total time per function, top first.
//   node tests/profile-top.js server.cpuprofile [rows]
import { readFileSync } from 'node:fs';

const profile = JSON.parse(readFileSync(process.argv[2], 'utf8')), rows = Number(process.argv[3] || 25);
const byId = new Map(profile.nodes.map(n => [n.id, n])), parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
// Sample i lasted timeDeltas[i + 1]; the last sample has no successor and is ignored.
const self = new Map();
profile.samples.forEach((id, i) => { const dt = profile.timeDeltas[i + 1] ?? 0; self.set(id, (self.get(id) ?? 0) + dt); });
const key = n => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.replace(/^.*\/(src|node:|public)/, '$1').replace(/^file:\/\/\//, '')}:${n.callFrame.lineNumber + 1}`;
const selfBy = new Map(), totalBy = new Map();
for (const [id, us] of self) {
  const n = byId.get(id); selfBy.set(key(n), (selfBy.get(key(n)) ?? 0) + us);
  // Total time: credit every distinct function on the stack once.
  const seen = new Set();
  for (let cur = id; cur !== undefined; cur = parent.get(cur)) { const k = key(byId.get(cur)); if (!seen.has(k)) { seen.add(k); totalBy.set(k, (totalBy.get(k) ?? 0) + us); } }
}
const all = [...self.values()].reduce((a, b) => a + b, 0), idle = [...self].filter(([id]) => byId.get(id).callFrame.functionName === '(idle)').reduce((a, [, us]) => a + us, 0);
console.log(`Профиль: ${(all / 1e6).toFixed(2)} с, из них простой ${(idle / 1e6).toFixed(2)} с, работа ${((all - idle) / 1e6).toFixed(2)} с`);
const table = (title, map) => {
  console.log('\n' + title);
  console.table([...map].filter(([k]) => !/^\((idle|root|program)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, rows)
    .map(([fn, us]) => ({ function: fn.slice(0, 90), ms: Math.round(us / 1000), share: (100 * us / (all - idle)).toFixed(1) + '%' })));
};
table('Собственное время (self)', selfBy);
table('Полное время (с вызванными функциями)', totalBy);
