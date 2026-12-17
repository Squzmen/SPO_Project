// Transport helpers shared by the REST API: errors, request bodies and response formats.
import { STATUS_CODES } from 'node:http';

export const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status, ...extra }); };

export const MAX_BODY = 200_000;
export const BODY_TYPES = ['application/json', 'application/x-www-form-urlencoded'];
export const mediaType = req => (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

export async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) fail('Слишком большой запрос.', 413); chunks.push(chunk); }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  const type = mediaType(req);
  if (type === 'application/json') {
    let parsed; try { parsed = JSON.parse(text); } catch { fail('Некорректный JSON.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('Тело запроса должно быть JSON-объектом.');
    return parsed;
  }
  if (type === 'application/x-www-form-urlencoded') return parseForm(text);
  fail('Поддерживаются тела application/json и application/x-www-form-urlencoded.', 415);
}

// Bracket notation: questions[0][options][]=А → {questions:[{options:['А']}]}.
// Objects whose keys are exactly 0..n-1 become arrays, so answers[12]=5 stays an object keyed by question ID.
export function parseForm(text) {
  const root = {};
  for (const [key, value] of new URLSearchParams(text)) {
    const parts = key.match(/^[^[\]]+|\[[^[\]]*\]/g)?.map(p => p.replace(/^\[|\]$/g, ''));
    const path = parts && parts.join('') === key.replace(/[[\]]/g, '') ? parts : [key];
    if (path.some(p => ['__proto__', 'constructor', 'prototype'].includes(p))) fail('Недопустимое имя поля.');
    if (path.length > 6) fail('Слишком глубокая вложенность полей формы.');
    let node = root;
    path.forEach((part, i) => {
      const last = i === path.length - 1;
      if (part === '') { if (!Array.isArray(node.__list)) node.__list = []; if (last) node.__list.push(value); else node.__list.push(node = {}); return; }
      if (/^\d+$/.test(part) && Number(part) > 1000) fail('Слишком большой индекс в поле формы.');
      if (last) node[part] = value; else node = node[part] = typeof node[part] === 'object' ? node[part] : {};
    });
  }
  const finish = node => {
    if (typeof node !== 'object' || node === null) return node;
    if (Array.isArray(node.__list)) return node.__list.map(finish);
    const keys = Object.keys(node);
    if (keys.length && keys.every((k, i) => k === String(i))) return keys.map(k => finish(node[k]));
    return Object.fromEntries(keys.map(k => [k, finish(node[k])]));
  };
  const result = finish(root);
  if (Array.isArray(result)) fail('Тело формы должно содержать именованные поля.');
  return result;
}

// Lenient scalar readers: form bodies carry strings, JSON bodies carry native types.
export const int = v => typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v) : NaN;
export const bool = v => v === true || v === 1 || ['true', '1', 'on'].includes(v);

export const FORMATS = { json: 'application/json', xml: 'application/xml', csv: 'text/csv' };
const ACCEPT = { 'application/json': 'json', 'application/problem+json': 'json', 'application/xml': 'xml', 'text/xml': 'xml', 'text/csv': 'csv' };

// ?format= wins over Accept. Browser navigations (Accept with text/html) receive the default format.
export function negotiate(req, url, available = ['json']) {
  const forced = url.searchParams.get('format');
  if (forced) {
    if (!available.includes(forced)) fail(`Формат «${forced}» недоступен для этого ресурса. Доступно: ${available.join(', ')}.`, 406);
    return forced;
  }
  const accept = (req.headers.accept || '*/*').toLowerCase();
  if (accept.includes('text/html')) return available[0];
  const ranges = accept.split(',').map(part => {
    const [type, ...params] = part.split(';').map(s => s.trim());
    const q = params.find(p => p.startsWith('q='));
    return { type, q: q ? Number(q.slice(2)) : 1 };
  }).filter(r => r.q > 0).sort((a, b) => b.q - a.q);
  for (const { type } of ranges) {
    if (type === '*/*') return available[0];
    if (type === 'application/*') { const f = available.find(f => f !== 'csv'); if (f) return f; }
    if (type === 'text/*' && available.includes('csv')) return 'csv';
    if (available.includes(ACCEPT[type])) return ACCEPT[type];
  }
  fail(`Нет подходящего формата ответа. Доступно: ${available.map(f => FORMATS[f]).join(', ')}.`, 406, { format: 'json' });
}

const escXml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
function xmlNode(name, value) {
  const valid = /^[A-Za-z_][\w.-]*$/.test(name) && !/^xml/i.test(name);
  const open = valid ? name : `entry key="${escXml(name)}"`, close = valid ? name : 'entry';
  if (value == null) return `<${open} nil="true"/>`;
  if (Array.isArray(value)) return `<${open}>${value.map(v => xmlNode('item', v)).join('')}</${close}>`;
  if (typeof value === 'object') return `<${open}>${Object.entries(value).map(([k, v]) => xmlNode(k, v)).join('')}</${close}>`;
  return `<${open}>${escXml(String(value))}</${close}>`;
}
export const toXml = (root, data) => `<?xml version="1.0" encoding="UTF-8"?>\n${xmlNode(root, data)}\n`;

// Semicolons and BOM open correctly in Russian Excel; formula-like strings are neutralised.
const csvCell = v => {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^\s*[=+@-]|^[\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
};
export const toCsv = rows => '﻿' + rows.map(r => r.map(csvCell).join(';')).join('\r\n') + '\r\n';

export function problem(status, detail, extra = {}) {
  return { type: 'about:blank', title: STATUS_CODES[status] || 'Error', status, detail, ...extra };
}

export function sendProblem(req, res, status, detail, requestId, extra = {}) {
  res.removeHeader('ETag');
  res.removeHeader('Content-Disposition');
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/problem+json; charset=utf-8');
  const body = problem(status, detail, { ...extra, requestId });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
}
