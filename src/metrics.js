// In-process counters exposed in Prometheus text format at GET /api/v1/metrics.
import { statSync } from 'node:fs';
import { one, dbPath, databaseOperations } from './store.js';

const started = Date.now();
const requests = new Map(), BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500];
const histogram = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };

export function observe(method, route, status, ms) {
  const key = `${method}|${route}|${status}`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
  BUCKETS.forEach((b, i) => { if (ms <= b) histogram.buckets[i]++; });
  histogram.sum += ms; histogram.count++;
}

const label = v => String(v).replace(/["\\\n]/g, c => '\\' + (c === '\n' ? 'n' : c));
export function metrics() {
  const counts = one(`SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM surveys) AS surveys,(SELECT COUNT(*) FROM surveys WHERE status='published') AS published,(SELECT COUNT(*) FROM responses) AS responses,(SELECT COUNT(*) FROM sessions WHERE expires>?) AS sessions`, Date.now());
  let size = 0; try { size = statSync(dbPath).size; } catch { /* :memory: or missing file */ }
  const mem = process.memoryUsage(), cpu = process.cpuUsage();
  const lines = [
    '# HELP opros_http_requests_total HTTP requests by method, route and status.', '# TYPE opros_http_requests_total counter',
    ...[...requests].map(([k, n]) => { const [m, r, s] = k.split('|'); return `opros_http_requests_total{method="${label(m)}",route="${label(r)}",status="${s}"} ${n}`; }),
    '# HELP opros_http_request_duration_ms Request duration in milliseconds.', '# TYPE opros_http_request_duration_ms histogram',
    ...BUCKETS.map((b, i) => `opros_http_request_duration_ms_bucket{le="${b}"} ${histogram.buckets[i]}`),
    `opros_http_request_duration_ms_bucket{le="+Inf"} ${histogram.count}`, `opros_http_request_duration_ms_sum ${histogram.sum.toFixed(1)}`, `opros_http_request_duration_ms_count ${histogram.count}`,
    '# TYPE opros_uptime_seconds gauge', `opros_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`,
    '# TYPE opros_process_cpu_seconds_total counter', `opros_process_cpu_seconds_total ${((cpu.user + cpu.system) / 1e6).toFixed(3)}`,
    '# TYPE opros_process_resident_memory_bytes gauge', `opros_process_resident_memory_bytes ${mem.rss}`,
    '# TYPE opros_process_heap_used_bytes gauge', `opros_process_heap_used_bytes ${mem.heapUsed}`,
    '# TYPE opros_database_size_bytes gauge', `opros_database_size_bytes ${size}`,
    ...[['operations_total', 'count'], ['errors_total', 'errors'], ['operation_duration_seconds_total', 'seconds']].flatMap(([name, field]) => [
      `# TYPE opros_database_${name} counter`,
      ...Object.entries(databaseOperations).map(([operation, stats]) => `opros_database_${name}{operation="${operation}"} ${stats[field]}`),
    ]),
    '# TYPE opros_entities gauge', ...Object.entries(counts).map(([k, v]) => `opros_entities{kind="${k}"} ${v}`),
  ];
  return lines.join('\n') + '\n';
}
export const uptime = () => Math.round((Date.now() - started) / 1000);
