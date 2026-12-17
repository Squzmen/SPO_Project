// Generates public/theme-dark.css from the light stylesheets: every color-bearing declaration is copied
// under a dark scope with its colors remapped. Run after changing colors in the light CSS:
//   node tools/build-dark-theme.mjs
// Scope: page-level rules (html, body) go under html.theme-dark; everything else under .dark-scope, a class
// carried by the site shell, the toast and the dialog. Keeping the theme on the shell itself (not on <html>)
// lets the page transition show a copy of the old theme next to the new one during the switch.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SOURCES = ['styles.css', 'refinement.css', 'catalog-theme.css', 'brand-animation.css', 'pages.css', 'dev-login.css'];

// ---- colors -------------------------------------------------------------------------------------------
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
function rgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map(v => Math.round((v + m) * 255));
}
const hex = n => n.toString(16).padStart(2, '0');
const PALE = 0.62;         // lighter than this, an accent is a "pale" fill that keeps its paleness
const DARK_TEXT = '#1d2128';

// ctx: 'text' (foreground), 'shadow' or 'surface' (backgrounds, borders, lines).
function remap([r, g, b, a], ctx) {
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255, [h, s, l] = hsl(r, g, b);
  let out;
  if (ctx === 'shadow') out = rgb(h, Math.min(s, 0.1), 0.02 + l * 0.05);
  // Neutrals invert into a near-black warm grey (the page lands near #262624) with bright text:
  // light surfaces compress into 10–21% lightness, dark text and borders spread over 56–97%.
  else if (chroma < 0.1) out = rgb(h, Math.min(s, 0.04), l > 0.55 ? 0.10 + (1 - l) * 0.40 : 0.97 - l * 0.75);
  // Orange → saturated blue. Buttons, the logo and other pale fills get the same rich blue as links (pale pastel
  // looked washed out on the dark page); only very pale large areas (selected options) stay lighter.
  else if (h >= 12 && h <= 52) out = ctx === 'text-on-inverted' ? rgb(210, 0.7, 0.3) : l >= 0.85 ? rgb(210, 1, 0.78) : l >= PALE ? rgb(210, 1, 0.64) : rgb(210, 0.95, 0.66);
  else out = ctx === 'text' && l < 0.5 ? rgb(h, s, 1 - l * 0.6) : [r, g, b];              // other hues keep their color
  return '#' + out.map(hex).join('') + (a < 1 ? hex(Math.round(a * 255)) : '');
}
function parseColor(token) {
  const t = token.toLowerCase();
  if (t === 'white') return [255, 255, 255, 1];
  if (t === 'black') return [0, 0, 0, 1];
  const m = t.match(/^(?:#|%23)([0-9a-f]+)$/);
  if (m) {
    let v = m[1]; if (v.length <= 4) v = [...v].map(c => c + c).join('');
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16), v.length === 8 ? parseInt(v.slice(6, 8), 16) / 255 : 1];
  }
  const f = t.match(/^rgba?\(([^)]*)\)$/);
  if (f) { const p = f[1].split(/[\s,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
  return null;
}
const COLOR = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b|%23[0-9a-fA-F]{6}|rgba?\([^)]*\)|\b(?:white|black)\b/g;
const isPaleAccent = token => { const c = parseColor(token); if (!c) return false; const [h, , l] = hsl(c[0], c[1], c[2]); return (Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3))) / 255 >= 0.1 && h >= 12 && h <= 52 && l >= PALE; };

// ---- a tolerant CSS parser for these (mostly minified) files ------------------------------------------
function parse(css, i = 0, until = false) {
  const nodes = [];
  while (i < css.length) {
    const ch = css[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (css.startsWith('/*', i)) { i = css.indexOf('*/', i + 2) + 2; continue; }
    if (ch === '}') return [nodes, i + 1];
    let j = i, depth = 0, quote = null;
    while (j < css.length) {
      const c = css[j];
      if (quote) { if (c === quote && css[j - 1] !== '\\') quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++; else if (c === ')') depth--;
      else if ((c === '{' || c === ';') && !depth) break;
      j++;
    }
    const prelude = css.slice(i, j).trim();
    if (css[j] === ';') { i = j + 1; continue; }            // @import / @charset
    if (/^@(media|supports|layer)/.test(prelude)) { const [children, next] = parse(css, j + 1, true); nodes.push({ type: 'at', prelude, children }); i = next; continue; }
    // A block body: find the matching brace (keyframes contain nested blocks).
    let k = j + 1, level = 1; quote = null;
    while (k < css.length && level) { const c = css[k]; if (quote) { if (c === quote && css[k - 1] !== '\\') quote = null; } else if (c === '"' || c === "'") quote = c; else if (c === '{') level++; else if (c === '}') level--; k++; }
    const body = css.slice(j + 1, k - 1);
    if (/^@(-webkit-)?keyframes/.test(prelude)) nodes.push({ type: 'keyframes', name: prelude.split(/\s+/)[1], body });
    else if (!prelude.startsWith('@')) nodes.push({ type: 'rule', selector: prelude, body });
    i = k;
  }
  return [nodes, i];
}
function declarations(body) {
  const out = []; let start = 0, depth = 0, quote = null;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '(') depth++; else if (c === ')') depth--;
    else if ((c === ';' || i === body.length) && !depth) { const d = body.slice(start, i).trim(); if (d) { const p = d.indexOf(':'); out.push([d.slice(0, p).trim(), d.slice(p + 1).trim()]); } start = i + 1; }
  }
  return out;
}
const splitSelectors = s => { const out = []; let depth = 0, start = 0; for (let i = 0; i < s.length; i++) { if ('(['.includes(s[i])) depth++; else if (')]'.includes(s[i])) depth--; else if (s[i] === ',' && !depth) { out.push(s.slice(start, i).trim()); start = i + 1; } } out.push(s.slice(start).trim()); return out; };

// ---- scoping ---------------------------------------------------------------------------------------------
const OWN_SCOPE = /^(\.site-shell|#toast|dialog)/;   // elements that carry .dark-scope themselves
// :where() adds no specificity, so every dark rule weighs exactly as much as its light original and wins only
// by coming later. The light stylesheets' own override order (e.g. .text-button over button) is preserved.
function scope(selector) {
  return splitSelectors(selector).map(s => {
    if (s === ':root') return ':where(.dark-scope)';
    if (/^(html|body)\b/.test(s)) return s.startsWith('html') ? 'html:where(.theme-dark)' + s.slice(4) : ':where(html.theme-dark) ' + s;
    const own = s.match(OWN_SCOPE);
    if (own) return own[1] + ':where(.dark-scope)' + s.slice(own[1].length);
    return ':where(.dark-scope) ' + s;
  }).join(',');
}
const contextOf = prop => /shadow/.test(prop) ? 'shadow' : /^(color|caret-color|fill|stroke|-webkit-text-fill-color|text-decoration-color|accent-color)$/.test(prop) || prop === '--muted' ? 'text' : 'surface';

// box-shadow is also used to draw shapes (the logo's second eye: 10px 0 0 #34302a). A dark, opaque, unblurred
// "shadow" is part of the drawing and inverts with the rest instead of turning black.
function drawnShadow(ctx, [r, g, b, a], value) {
  if (ctx !== 'shadow' || a < 0.9) return false;
  const [, , l] = hsl(r, g, b);
  return l < 0.35 && /^-?\d+(\.\d+)?(px)?\s+-?\d+(\.\d+)?(px)?\s+0(px)?\s/.test(value.trim());
}

const coloredKeyframes = new Set();
// Collected up front: a rule may start an animation before the file defines its keyframes.
const collectKeyframes = nodes => nodes.forEach(n => { if (n.type === 'at') collectKeyframes(n.children); if (n.type === 'keyframes' && n.body.match(COLOR)) coloredKeyframes.add(n.name); });
function convertRule(selector, body) {
  const decls = declarations(body).filter(([p]) => p);
  // A pale accent fill stays pale, so its text must stay dark.
  // A dark neutral plate turns light, so colored text on it must turn dark (e.g. the test panel tag).
  const darkFill = decls.some(([p, v]) => /^background/.test(p) && (resolveVars(v).match(COLOR) || []).some(t => { const c = parseColor(t); if (!c) return false; const [, , l] = hsl(c[0], c[1], c[2]); return l < 0.35 && (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])) / 255 < 0.1; }));
  const paleFill = decls.some(([p, v]) => /^background/.test(p) && (resolveVars(v).match(COLOR) || []).some(isPaleAccent));
  const out = [];
  for (const [prop, value] of decls) {
    if (/^animation(-name)?$/.test(prop)) {
      const renamed = value.replace(/[\w-]+/g, w => coloredKeyframes.has(w) ? w + '--dark' : w);
      if (renamed !== value) out.push(`${prop}:${renamed}`);
      continue;
    }
    if (!value.match(COLOR) || /^--grid/.test(prop)) continue;
    const ctx = contextOf(prop) === 'text' && darkFill ? 'text-on-inverted' : contextOf(prop);
    if (ctx === 'text' && paleFill) { out.push(`${prop}:${DARK_TEXT}`); continue; }
    const mapped = value.replace(COLOR, token => { const c = parseColor(token); if (!c) return token; const m = remap(c, drawnShadow(ctx, c, value) ? 'surface' : ctx); return token.startsWith('%23') ? '%23' + m.slice(1, 7) : m; });
    if (mapped !== value) out.push(`${prop}:${mapped}`);
  }
  if (paleFill && !decls.some(([p]) => p === 'color')) out.push(`color:${DARK_TEXT}`);
  return out.length ? `${scope(selector)}{${out.join(';')}}` : '';
}
function convert(nodes) {
  return nodes.map(n => {
    if (n.type === 'rule') return convertRule(n.selector, n.body);
    if (n.type === 'at') { const inner = convert(n.children); return inner ? `${n.prelude}{${inner}}` : ''; }
    if (n.type === 'keyframes' && n.body.match(COLOR)) {
      coloredKeyframes.add(n.name);
      // Keyframes cannot be scoped: emit a recolored copy and point dark-scoped animations at it.
      const body = n.body.replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, decl) => `${sel}{${declarations(decl).map(([p, v]) => `${p}:${v.replace(COLOR, t => { const c = parseColor(t); return c ? remap(c, contextOf(p)) : t; })}`).join(';')}}`);
      return `@keyframes ${n.name}--dark{${body}}`;
    }
    return '';
  }).filter(Boolean).join('\n');
}

// Custom properties defined with colors (e.g. --orange), so a background set through var() is recognised too.
const variables = new Map();
const collectVariables = nodes => nodes.forEach(n => { if (n.type === 'at') collectVariables(n.children); if (n.type === 'rule') for (const [p, v] of declarations(n.body)) if (p.startsWith('--') && v.match(COLOR)) variables.set(p, v); });
SOURCES.forEach(file => { const nodes = parse(readFileSync(join(publicDir, file), 'utf8'))[0]; collectVariables(nodes); collectKeyframes(nodes); });
function resolveVars(value) { return value.replace(/var\((--[\w-]+)[^)]*\)/g, (m, name) => variables.get(name) ?? m); }

const parts = SOURCES.map(file => `/* ${file} */\n` + convert(parse(readFileSync(join(publicDir, file), 'utf8'))[0]));
const header = `/* GENERATED by tools/build-dark-theme.mjs from ${SOURCES.join(', ')} — do not edit by hand.
   Neutrals invert (white → dark grey), pale orange → pale blue of the same lightness, darker orange → light blue,
   shadows → near black; text on pale fills stays dark. Manual dark-theme rules live in theme.css. */\n`;
const output = header + parts.join('\n') + '\n';
writeFileSync(join(publicDir, 'theme-dark.css'), output);
console.log(`theme-dark.css: ${output.split('\n').length} lines, ${(output.match(/\{/g) || []).length} blocks`);
