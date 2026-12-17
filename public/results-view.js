// Rendering of aggregated results (author page and public summary) and of single answers.
import { esc, matrixResults } from '/components.js?v=3';

const pct = (n, total) => total ? Math.round(n / total * 100) : 0;
const bar = (label, count, total) => `<div class="result-row"><div class="result-label"><span>${label}</span><span>${count} · ${pct(count, total)}%</span></div><progress max="${Math.max(total, 1)}" value="${count}"></progress></div>`;
const CHOICE = ['radio', 'checkbox', 'select'];

// Human-readable answer for review screens and questionnaire cards.
export function formatAnswer(q, v) {
  if (v == null || v === '') return '—';
  const label = id => q.options.find(o => o.id === id)?.label;
  if (CHOICE.includes(q.type)) {
    const ids = typeof v === 'number' ? [v] : Array.isArray(v) ? v : v.choices ?? [];
    return [...ids.map(label).filter(Boolean), ...(v.other ? [`Другое: ${v.other}`] : [])].join(', ') || '—';
  }
  if (q.type === 'rating') return q.rating.rows.map((row, i) => v[i] ? `${row}: ${q.rating.labels[v[i] - 1]}` : '').filter(Boolean).join(' · ') || '—';
  if (q.type === 'scale') return `${v} из ${q.maxValue}`;
  if (q.type === 'short' && q.format === 'date') return new Date(v + 'T00:00:00').toLocaleDateString('ru-RU', { dateStyle: 'long' });
  return String(v);
}

function conditionNote(q, all) {
  if (!q.showIf) return '';
  const source = all.find(x => x.id === q.showIf.questionId), option = source?.options.find(o => o.id === q.showIf.optionId);
  return `<p class="notice">Вопрос показывался только тем, кто выбрал «${esc(option?.label ?? '?')}» в вопросе «${esc(source?.title ?? '?')}»${q.shown !== null ? ` (${q.shown} анк.)` : ''}. Проценты считаются от ответивших на него.</p>`;
}
function statsLine(s) {
  return s ? `<div class="result-stats">${[['Среднее', s.avg], ['Медиана', s.median], ['Мин.', s.min], ['Макс.', s.max]].map(([l, v]) => `<div><span>${l}</span><strong>${String(v).replace('.', ',')}</strong></div>`).join('')}</div>` : '';
}

// One block per survey item; sections become headings, question numbers skip them.
export function resultBlocks(results, total, { texts = true } = {}) {
  let n = 0;
  return results.map(q => {
    if (q.type === 'section') return `<div class="section-head result-section"><div><div class="eyebrow">Раздел</div><h2>${esc(q.title)}</h2>${q.hint ? `<p class="muted">${esc(q.hint)}</p>` : ''}</div></div>`;
    n++;
    const base = q.shown ?? total;
    let body = '';
    if (q.type === 'rating') body = matrixResults(q);
    else if (CHOICE.includes(q.type)) {
      body = q.counts.map(o => bar(esc(o.label), o.count, q.answered)).join('');
      if (q.other) body += bar('Другое (свой вариант)', q.other.count, q.answered) + (texts ? q.other.texts.map(t => `<div class="text-answer">${esc(t)}</div>`).join('') : '');
    } else if (q.type === 'scale') {
      body = statsLine(q.stats) + (q.nps !== null ? `<p class="muted nps">NPS: <strong>${q.nps > 0 ? '+' : ''}${q.nps}</strong> — доля 9–10 минус доля 0–6</p>` : '')
        + q.distribution.map((d, i) => bar(`${d.value}${i === 0 && q.minLabel ? ` — ${esc(q.minLabel)}` : ''}${i === q.distribution.length - 1 && q.maxLabel ? ` — ${esc(q.maxLabel)}` : ''}`, d.count, q.answered)).join('');
    } else {
      body = (q.format === 'number' ? statsLine(q.stats) : '') + (texts ? q.texts.map(t => `<div class="text-answer">${esc(q.type === 'short' && q.format === 'date' ? formatAnswer(q, t) : t)}</div>`).join('') : '');
      if (!texts && q.type !== 'short') body += '<p class="muted">Текстовые ответы видит только автор.</p>';
      if (!texts && q.type === 'short' && q.format !== 'number') body += '<p class="muted">Ответы видит только автор.</p>';
    }
    return `<section class="panel"><h3>${n}. ${esc(q.title)}</h3>${conditionNote(q, results)}<p class="muted">Ответили: ${q.answered} из ${base}${q.type === 'checkbox' ? ' · Можно выбрать несколько вариантов' : ''}</p>${body}</section>`;
  }).join('');
}
