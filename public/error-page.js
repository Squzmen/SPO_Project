// Error page: a huge status code, its meaning, and a lake scene where Claude's mascot is fishing.
// Ripples loop every 2 s, the float may bite every 3 s (50%), and every 5 s Claude says a new line, typed letter by letter.
const MEANINGS = {
  400: 'Некорректный запрос', 401: 'Нужно войти в аккаунт', 403: 'Доступ запрещён', 404: 'Страница не найдена',
  409: 'Конфликт данных', 410: 'Страница больше недоступна', 413: 'Слишком большой запрос', 429: 'Слишком много запросов',
  500: 'Ошибка сервера', 503: 'Сервер недоступен',
};
const LINES = [
  'Ты как сюда попал?',
  'Ну и долго ты тут сидеть будешь',
  'Ща ща, я рыбу поймаю и помогу тебе',
  'Уходи, а то рыбу распугаешь',
  'Ну вот сорвалась из-за тебя...',
];
const RIPPLE_MS = 2000, BITE_MS = 3000, BITE_CHANCE = 0.5, SAY_MS = 10000, SHOW_MS = 6000, TYPE_MS = 45;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Errors raised by the API carry .status; a failed fetch (network) is a TypeError.
export const statusOf = error => error?.status || (error instanceof TypeError ? 503 : 500);

// Claude's mascot as pixel art on a 6px grid: a wide body, side arms, two eyes and four short legs.
const P = 6;
const px = (x, y, w, h, cls) => `<rect class="${cls}" x="${x * P}" y="${y * P}" width="${w * P}" height="${h * P}"/>`;
const mascot = (x, y, scale = 1) => `<g class="clawd" transform="translate(${x} ${y}) scale(${scale})">
  ${px(1, 0, 8, 5, 'clawd-body')}${px(0, 2, 1, 2, 'clawd-body')}${px(9, 2, 1, 2, 'clawd-body')}
  ${px(3, 1, 1, 2, 'clawd-eye')}${px(6, 1, 1, 2, 'clawd-eye')}
  ${px(1.5, 5, 1, 2, 'clawd-body')}${px(3.5, 5, 1, 2, 'clawd-body')}${px(5.5, 5, 1, 2, 'clawd-body')}${px(7.5, 5, 1, 2, 'clawd-body')}
</g>`;
// Reeds grow out of the water: each base sits inside the lake's rounded shore.
const reed = (x, base, height, lean) => `<g class="reed"><path class="reed-stem" d="M${x} ${base} Q${x + lean / 2} ${base - height / 2} ${x + lean} ${base - height}"/><rect class="reed-head" x="${x + lean - 4}" y="${base - height - 4}" width="8" height="26" rx="4"/></g>`;
const lily = (x, y, scale, flower) => `<g class="lily" transform="translate(${x} ${y}) scale(${scale})"><path class="lily-pad" d="M0 0 L22 -6 A24 9 0 1 1 22 5 Z"/>${flower ? '<g class="lily-flower" transform="translate(-4 -6) scale(1.6)"><path d="M0 0 L-7 -10 L-2 -1 Z M0 0 L0 -13 L3 -1 Z M0 0 L8 -9 L2 0 Z"/><circle class="lily-center" cx="0" cy="-2" r="2.6"/></g>' : ''}</g>`;

function scene() {
  const bobberX = 330, waterY = 214;
  return `<svg class="lake" viewBox="0 0 800 330" role="img" aria-label="Маскот Claude рыбачит на причале у озера">
    <path class="lake-water" d="M22 236 C18 214 60 204 130 205 C230 207 300 199 400 203 C520 207 620 199 720 204 C778 207 792 226 786 252 C780 290 760 316 700 320 C560 328 420 318 290 323 C180 327 80 324 46 306 C24 294 26 260 22 236 Z"/>
    <g class="lake-lines"><path d="M70 252 h70 M190 274 h90 M470 262 h60 M600 296 h100 M110 306 h70 M330 300 h60"/></g>
    ${[reed(62, 286, 150, -8), reed(78, 292, 182, 6), reed(94, 288, 128, 14), reed(110, 296, 168, -4), reed(128, 290, 140, 10), reed(712, 286, 120, -12), reed(728, 292, 150, 4), reed(746, 284, 132, -6)].join('')}
    ${lily(170, 248, 1, true)}${lily(238, 286, .8, false)}${lily(120, 300, .9, false)}${lily(560, 300, .85, true)}
    <!-- The pier ends at x=690, leaving open water for the right-hand reeds. -->
    <g class="pier"><rect class="pier-post" x="472" y="168" width="12" height="104"/><rect class="pier-post" x="560" y="168" width="12" height="96"/><rect class="pier-post" x="648" y="168" width="12" height="100"/>
      <rect class="pier-deck" x="452" y="158" width="238" height="14"/><path class="pier-gaps" d="M500 158 v14 M550 158 v14 M600 158 v14 M650 158 v14"/></g>
    <g class="ripples" transform="translate(${bobberX} ${waterY})"><ellipse class="ripple" rx="22" ry="5"/><ellipse class="ripple ripple-2" rx="22" ry="5"/></g>
    <path class="rod" d="M470 120 L384 46"/>
    <path class="fishing-line" d="M384 46 Q${bobberX + 30} 120 ${bobberX} ${waterY - 6}"/>
    <g class="bobber" transform="translate(${bobberX} ${waterY - 6})"><g class="bobber-body"><rect class="bobber-stick" x="-1" y="-10" width="2" height="6"/><path class="bobber-top" d="M-6 0 A6 6 0 0 1 6 0 Z"/><path class="bobber-bottom" d="M-6 0 A6 6 0 0 0 6 0 Z"/></g></g>
    ${mascot(462, 105.5, 1.25)}
  </svg>`;
}

export function errorPage(app, error, esc) {
  const status = statusOf(error), meaning = MEANINGS[status] ?? (status >= 500 ? MEANINGS[500] : 'Что-то пошло не так');
  app.innerHTML = `<section class="error-page">
    <div class="error-code" aria-hidden="true">${status}</div>
    <h1 class="error-meaning">${esc(meaning)}<span class="sr-only"> (ошибка ${status})</span></h1>
    <div class="error-scene">${scene()}<div class="claude-says" role="status" aria-live="polite" hidden><span class="claude-text"></span></div></div>
    <a class="button" href="#/">На главную</a>
  </section>`;
  startScene(app.querySelector('.error-scene'));
}

function startScene(root) {
  const timers = [], bubble = root.querySelector('.claude-says'), text = root.querySelector('.claude-text'), bobber = root.querySelector('.bobber-body');
  // Timers stop by themselves once the page is replaced by another route.
  // While a page transition covers the scene, its timers wait: the scene is hidden and repaints would slow the flip.
  const covered = () => document.documentElement.classList.contains('pt-running');
  const every = (ms, fn) => { const id = setInterval(() => { if (!root.isConnected) { timers.forEach(clearInterval); return; } if (!covered()) fn(); }, ms); timers.push(id); return id; };
  root.querySelector('.ripples').style.setProperty('--ripple-ms', RIPPLE_MS + 'ms');
  every(BITE_MS, () => {
    if (reduced() || Math.random() >= BITE_CHANCE) return;
    bobber.classList.remove('biting'); void bobber.getBoundingClientRect(); bobber.classList.add('biting');
  });
  bobber.addEventListener('animationend', () => bobber.classList.remove('biting'));
  // A shuffled bag of lines: every appearance says a different one, and a new round never repeats the last line.
  let bag = [], last = null, typing = 0;
  const nextLine = () => {
    if (!bag.length) { bag = LINES.filter(l => l !== last).sort(() => Math.random() - .5); if (last !== null) bag.splice(1 + Math.floor(Math.random() * bag.length), 0, last); }
    return last = bag.shift();
  };
  const say = () => {
    const line = nextLine();
    clearInterval(typing); place(line); text.textContent = ''; bubble.hidden = false; bubble.classList.remove('leaving');
    if (reduced()) text.textContent = line;
    else { let i = 0; typing = setInterval(() => { if (!root.isConnected) return clearInterval(typing); if (covered()) return; text.textContent = line.slice(0, ++i); if (i >= line.length) clearInterval(typing); }, TYPE_MS); }
    setTimeout(() => bubble.classList.add('leaving'), SHOW_MS);
  };
  // Scene coordinates (viewBox 800×330): head top-left 468,105, head centre x 499; the rod runs up-left to 384,46.
  const place = line => {
    const width = root.clientWidth, height = root.querySelector('.lake').clientHeight, k = width / 800;
    text.textContent = line; bubble.hidden = false; bubble.style.width = '';
    const w = Math.ceil(bubble.getBoundingClientRect().width) + 2, headX = 499 * k;
    bubble.style.width = w + 'px';
    let left = 476 * k, bottom = 105 * k - 12;           // right of the head, clear of the rod
    if (left + w > width) { left = Math.min(Math.max(headX - w / 2, 0), width - w); bottom = 40 * k - 10; } // above the rod tip
    bubble.style.left = left + 'px'; bubble.style.top = bottom + 'px';
    bubble.style.setProperty('--tail', Math.min(Math.max(headX - left, 14), w - 14) + 'px');
    bubble.style.setProperty('--tail-length', Math.max(105 * k - bottom - 4, 8) + 'px');
    bubble.hidden = true; text.textContent = '';
  };
  // The first line waits until the scene is actually visible (after the page transition).
  const first = setInterval(() => { if (!root.isConnected) return clearInterval(first); if (!covered()) { clearInterval(first); setTimeout(() => root.isConnected && say(), 900); } }, 200);
  every(SAY_MS, say);
}
