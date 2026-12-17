// Page transition: the background grid squares flip diagonal by diagonal — forward from the top-left corner to the
// bottom-right, back from the top-right to the bottom-left; a diagonal starts when the previous one is a quarter of the way turned, so
// along a row four squares move at once and the wave reads as one smooth motion.
// The front of each square shows its piece of the old page, the back — of the new one; black shows behind a turning square.
// Browsers cannot screenshot the DOM, so a copy of the site shell is serialised into an SVG <foreignObject> together with
// the page's CSS; the browser lays that picture out and rasterises it once, and every face shows its part of it as a
// background. Two pictures replace two DOM copies per square (≈19 000 nodes on a 1440×900 window, docs/PERFORMANCE.md).
// If a picture cannot be made in time, the faces fall back to holding DOM copies clipped to their square.
const TOTAL_MS = 2060;            // whole transition including loading of the next page
const MARGIN_MS = 50;             // headroom for the first render of the squares and timer drift
const MAX_FLIP_MS = 500;          // a single square never turns slower than this
const OVERLAP = 4;                // squares in motion at once along a row
const PICTURE_TIMEOUT_MS = 500;   // a picture not decoded by then is replaced by DOM copies
const NODE_BUDGET = 60000;        // DOM-copy fallback: above this many cloned nodes squares are grouped into whole columns
let current = null;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function grid() {
  const css = getComputedStyle(document.documentElement), num = name => parseFloat(css.getPropertyValue(name)) || 0;
  return { size: num('--grid-size') || 112, gx: num('--grid-x'), gy: num('--grid-y') };
}
// Positions of grid lines that cover [0, length): the first cell may start before 0 so the squares sit on the background lines.
function lines(offset, size, length) {
  const first = ((offset % size) + size) % size, out = [];
  for (let p = first ? first - size : 0; p < length; p += size) out.push(p);
  return out;
}

// Everything visible on the page background (only the site shell now; list more selectors to include them).
const ROOTS = '.site-shell', FORM_CONTROL = /^(INPUT|SELECT|TEXTAREA|BUTTON)$/, SINGLE_LINE = /^(BUTTON|A)$/;
// Lines of text an element occupies on screen (one client rect per line box of its contents).
function lineCount(el) {
  const range = document.createRange(); range.selectNodeContents(el);
  // Icons and text of one line sit a few pixels apart; only a bigger gap starts a new line.
  const bottoms = [...range.getClientRects()].filter(r => r.width && r.height).map(r => r.bottom).sort((a, b) => a - b);
  return bottoms.filter((b, i) => i === 0 || b - bottoms[i - 1] > 8).length;
}
function snapshot(g) {
  // Copies already sitting on the squares of a running transition carry the same classes; skip them.
  const roots = [...document.querySelectorAll(ROOTS)].filter(root => !root.closest('.pt-overlay'));
  const shell = roots.find(root => root.matches('.site-shell'));
  if (!shell) return null;
  const pieces = roots.map(root => copy(root, g));
  // The root classes are read now: a theme switch changes them right after this call, before the picture is drawn.
  const html = document.documentElement, body = document.body;
  return { pieces, nodes: pieces.reduce((n, p) => n + p.nodes, 0), dark: shell.classList.contains('dark-scope'), width: innerWidth, height: innerHeight,
    root: { htmlClass: html.className, htmlStyle: html.getAttribute('style') || '', bodyClass: body.className, bodyStyle: body.getAttribute('style') || '' } };
}
function copy(shell, g) {
  const rect = shell.getBoundingClientRect(), clone = shell.cloneNode(true);
  // cloneNode copies attributes, not what the user typed or ticked. Both the property and the attribute are set:
  // DOM copies show the property, the serialised picture only knows attributes.
  const from = shell.querySelectorAll('input,textarea,select'), to = clone.querySelectorAll('input,textarea,select');
  from.forEach((el, i) => {
    const c = to[i];
    if (el.type === 'checkbox' || el.type === 'radio') { c.checked = el.checked; c.toggleAttribute('checked', el.checked); }
    else if (el.tagName === 'SELECT') { c.value = el.value; [...c.options].forEach((o, k) => o.toggleAttribute('selected', k === el.selectedIndex)); }
    else if (el.tagName === 'TEXTAREA') { c.value = el.value; c.textContent = el.value; }
    else if (el.type !== 'file') { c.value = el.value; c.setAttribute('value', el.value); }
  });
  // Only the visible part ends up on the squares. Cutting everything that starts below the window keeps the copies
  // light on long pages (API reference, results); later content never moves earlier content, so what stays visible is unchanged.
  // Form controls are pinned to their on-screen size: inside a picture native controls get their own intrinsic
  // widths, which made e.g. the sort dropdown wrap and pushed the rest of the page down.
  const originals = shell.getElementsByTagName('*'), copies = [...clone.getElementsByTagName('*')], limit = innerHeight + 40;
  for (let i = originals.length - 1; i >= 0; i--) {
    const box = originals[i].getBoundingClientRect();
    if (box.top > limit) { copies[i].remove(); continue; }
    if (FORM_CONTROL.test(originals[i].tagName)) Object.assign(copies[i].style, { boxSizing: 'border-box', width: box.width + 'px', height: box.height + 'px', flex: 'none' });
    // A picture lays text out a little wider; one-line labels of buttons and links would wrap inside their box.
    if (SINGLE_LINE.test(originals[i].tagName) && lineCount(originals[i]) === 1) copies[i].style.whiteSpace = 'nowrap';
  }
  // A fixed background inside a transformed parent stops being fixed; pin main's grid to the viewport lines explicitly.
  const main = shell.querySelector('main'), mainClone = clone.querySelector('main');
  if (main && mainClone) { const m = main.getBoundingClientRect(); mainClone.style.backgroundAttachment = 'scroll'; mainClone.style.backgroundPosition = `${g.gx - m.left}px ${g.gy - m.top}px`; }
  clone.classList.add('pt-shell'); clone.setAttribute('inert', ''); clone.setAttribute('aria-hidden', 'true');
  Object.assign(clone.style, { width: rect.width + 'px', margin: '0' });
  return { clone, rect, nodes: clone.getElementsByTagName('*').length + 1 };
}
// DOM-copy faces: the fallback when no picture is available.
function fill(face, shot, x, y, g) {
  face.style.backgroundPosition = `${g.gx - x}px ${g.gy - y}px`;
  if (!shot) return;
  face.classList.toggle('pt-dark', shot.dark);
  for (const { clone, rect } of shot.pieces) {
    const piece = clone.cloneNode(true);
    piece.style.left = rect.left - x + 'px'; piece.style.top = rect.top - y + 'px';
    face.append(piece);
  }
}

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────
// An SVG used as an image loads nothing from outside, so the page CSS goes in as text and web fonts as data: URLs.
// The stylesheets do not change while the page is open; the text is built once (again if a stylesheet is added).
let styles = { key: '', css: '' };
const fonts = new Map();
const sheetKey = () => [...document.styleSheets].map(s => s.href).join('|');
function inlineFonts() {
  for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSFontFaceRule)) continue;
    for (const [, url] of rule.cssText.matchAll(/url\("?([^")]+)"?\)/g)) if (!url.startsWith('data:') && !fonts.has(url)) {
      fonts.set(url, fetch(new URL(url, sheet.href || location.href)).then(r => r.blob()).then(blob => new Promise(done => {
        const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(blob);
      })).catch(() => null));
    }
  }
}
async function pageCss() {
  if (styles.key === sheetKey()) return styles.css;
  inlineFonts();
  const key = sheetKey(), data = new Map(await Promise.all([...fonts].map(async ([url, p]) => [url, await p])));
  let css = '';
  for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) css += rule.cssText.replace(/url\("?([^")]+)"?\)/g, (m, url) => data.get(url) ? `url("${data.get(url)}")` : m) + '\n';
  // A picture is still: animations would only cost time while it is laid out.
  styles = { key, css: css.replaceAll(']]>', ']] >') + '*,*::before,*::after{animation:none!important;transition:none!important}' };
  return styles.css;
}
// Fonts are read while the first page is shown, so the first transition does not wait for them.
pageCss().catch(() => {});

const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
async function picture(shot) {
  const css = await pageCss(), { root, width, height } = shot, serializer = new XMLSerializer();
  const pieces = shot.pieces.map(({ clone, rect }) => {
    const piece = clone.cloneNode(true);
    piece.style.left = rect.left + 'px'; piece.style.top = rect.top + 'px';
    return serializer.serializeToString(piece);
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="100%" height="100%">`
    + `<html xmlns="http://www.w3.org/1999/xhtml" class="${attr(root.htmlClass)}" style="${attr(root.htmlStyle)}"><head><style><![CDATA[${css}]]></style></head>`
    + `<body class="${attr(root.bodyClass)}" style="${attr(root.bodyStyle)};margin:0;width:${width}px;height:${height}px;overflow:hidden;position:relative">${pieces}</body></html></foreignObject></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), img = new Image();
  img.src = url;
  await img.decode();
  return url;
}
const timeout = ms => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
function showPicture(face, url, x, y) {
  Object.assign(face.style, { backgroundImage: `url("${url}")`, backgroundSize: `${innerWidth}px ${innerHeight}px`, backgroundPosition: `${-x}px ${-y}px` });
}

// ── Scroll lock ─────────────────────────────────────────────────────────────────────────────────────────────────
// The squares show the page at the scroll position of its snapshot; scrolling under them made the page jump when
// they disappeared. Wheel, touch and keyboard scrolling are cancelled; a drag of the scrollbar is undone. Hiding the
// overflow is not an option: the scrollbar would vanish and the page width change under the pictures.
const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const editable = el => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const block = e => { if (e.type !== 'keydown' || (SCROLL_KEYS.has(e.key) && !editable(e.target))) e.preventDefault(); };
// Until the new page is snapshotted the app itself scrolls to its top; from then on the position is held.
const hold = () => { if (current?.lockY != null && (scrollY !== current.lockY || scrollX !== current.lockX)) scrollTo(current.lockX, current.lockY); };
function lockScroll(on) {
  const method = on ? 'addEventListener' : 'removeEventListener', opts = { passive: false, capture: true };
  for (const type of ['wheel', 'touchmove', 'keydown']) window[method](type, block, opts);
  window[method]('scroll', hold, { capture: true });
}

export function cancelTransition() {
  if (current) { clearTimeout(current.timer); current.overlay.remove(); current.urls.forEach(u => u.then(URL.revokeObjectURL, () => {})); current = null; lockScroll(false); }
  document.documentElement.classList.remove('pt-running');
}

// Called before the next page replaces the DOM: covers the screen with the current page and starts drawing its picture.
export function beginTransition(direction = 'forward') {
  cancelTransition();
  if (reducedMotion()) return null;
  performance.mark('pt-begin');
  const g = grid(), old = snapshot(g);
  if (!old) return null;
  const xs = lines(g.gx, g.size, innerWidth), ys = lines(g.gy, g.size, innerHeight);
  const overlay = document.createElement('div');
  // While the picture is drawn, one DOM copy of the page (the cover) stands in for it under transparent squares.
  overlay.className = 'pt-overlay pt-pending'; overlay.setAttribute('aria-hidden', 'true');
  const cover = document.createElement('div');
  cover.className = 'pt-face pt-cover'; fill(cover, old, 0, 0, g); overlay.append(cover);
  const back = direction === 'back', tiles = [];
  if (back) overlay.classList.add('pt-reverse');
  xs.forEach((x, column) => ys.forEach((y, row) => {
    // Diagonal number: forward counts from the left edge, back from the right one; rows add from the top.
    const step = (back ? xs.length - 1 - column : column) + row;
    const tile = document.createElement('div'), card = document.createElement('div'), front = document.createElement('div'), backFace = document.createElement('div');
    tile.className = 'pt-tile'; card.className = 'pt-card'; front.className = 'pt-face pt-front'; backFace.className = 'pt-face pt-back';
    Object.assign(tile.style, { left: x + 'px', top: y + 'px', width: g.size + 'px', height: g.size + 'px' });
    card.append(front, backFace); tile.append(card); overlay.append(tile);
    tiles.push({ tile, front, back: backFace, x, y, step });
  }));
  document.body.append(overlay);
  // The live page under the squares is hidden; pausing its animations spares a repaint under the layers every frame.
  document.documentElement.classList.add('pt-running');
  lockScroll(true);
  const oldPicture = picture(old);
  oldPicture.catch(() => {});
  performance.measure('pt-prepare-old', 'pt-begin');
  return current = { overlay, cover, tiles, old, oldPicture, urls: [oldPicture], cols: xs.length, steps: Math.max(...tiles.map(t => t.step)) + 1, g, started: performance.now(), timer: 0 };
}

// Called once the next page is rendered: puts both pictures on the squares and flips them.
export async function finishTransition(transition) {
  if (!transition || transition !== current) return;
  performance.mark('pt-finish');
  transition.lockX = scrollX; transition.lockY = scrollY;
  const fresh = snapshot(transition.g), newPicture = fresh ? picture(fresh) : Promise.reject(new Error('no page'));
  transition.urls.push(newPicture); newPicture.catch(() => {});
  let urls = null;
  try { urls = await Promise.race([Promise.all([transition.oldPicture, newPicture]), timeout(PICTURE_TIMEOUT_MS)]); } catch { /* fall back below */ }
  if (transition !== current) return;
  const { tiles, g, old } = transition;
  if (urls) for (const t of tiles) { showPicture(t.front, urls[0], t.x, t.y); showPicture(t.back, urls[1], t.x, t.y); }
  else if (tiles.length * (old.nodes + (fresh?.nodes ?? 0)) <= NODE_BUDGET) for (const t of tiles) { fill(t.front, old, t.x, t.y, g); fill(t.back, fresh, t.x, t.y, g); }
  else { cancelTransition(); return; } // too heavy to copy per square: show the new page at once
  transition.overlay.classList.remove('pt-pending'); transition.cover.remove();
  performance.measure('pt-prepare-new', 'pt-finish');
  // Start flipping only after the faces have been rasterised: the first paint of all squares is the slow
  // frame, and a running animation would skip whole columns during it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (transition !== current) return;
    const left = TOTAL_MS - MARGIN_MS - (performance.now() - transition.started);
    // Loading ate the budget: show the page at once instead of exceeding the time limit.
    if (left < 250) { cancelTransition(); return; }
    // Each diagonal starts 1/OVERLAP of a turn after the previous one: the wave lasts one turn plus (steps - 1) such offsets.
    const duration = Math.min(MAX_FLIP_MS, Math.floor(left / (1 + (transition.steps - 1) / OVERLAP))), offset = duration / OVERLAP;
    for (const { tile, step } of transition.tiles) {
      tile.style.setProperty('--pt-duration', duration + 'ms');
      tile.style.setProperty('--pt-delay', step * offset + 'ms');
    }
    transition.overlay.classList.add('pt-play');
    performance.mark('pt-play');
    transition.timer = setTimeout(cancelTransition, duration + offset * (transition.steps - 1) + 20);
  }));
}
