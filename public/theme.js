// Light / dark theme. The dark colors come from theme-dark.css (generated) and theme.css; they apply inside
// elements with .dark-scope, so copies of the old theme stay intact during the switching animation.
import { beginTransition, finishTransition } from '/page-transition.js?v=21';

const SCOPED = ['.site-shell', '#toast', '#confirm'];
const TRANSITION_MS = 2170;
export const isDark = () => document.documentElement.classList.contains('theme-dark');
export function applyTheme(dark) {
  document.documentElement.classList.toggle('theme-dark', dark);
  for (const selector of SCOPED) document.querySelector(selector)?.classList.toggle('dark-scope', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#292926' : '#f5a86f');
  try { localStorage.setItem('opros-theme', dark ? 'dark' : 'light'); } catch { /* the choice just will not persist */ }
}
// Same square flip as page navigation: turning dark runs from the left edge, turning light from the right.
function switchTheme() {
  const dark = !isDark(), transition = beginTransition(dark ? 'forward' : 'back');
  applyTheme(dark);
  finishTransition(transition);
}

// The switch hangs from the header's bottom border as a tab, its right edge flush with the content.
// Header height and content padding change across breakpoints, so the tab follows the real values.
function placeTab() {
  const tab = document.querySelector('.theme-tab'), header = document.querySelector('.site-shell > header'), main = document.querySelector('.site-shell > main');
  if (!tab || !header || !main) return;
  tab.style.setProperty('--tab-top', header.offsetTop + header.offsetHeight + 'px');
  tab.style.setProperty('--tab-right', getComputedStyle(main).paddingRight);
  // Keep at least 8px between the tab and the content below; on phones the tab is in the flow and needs nothing.
  main.style.paddingTop = '';
  if (getComputedStyle(tab).position === 'absolute') {
    const room = tab.offsetHeight + 8, padding = parseFloat(getComputedStyle(main).paddingTop);
    if (padding < room) main.style.paddingTop = room + 'px';
  }
}

// The slider moves first; the page starts turning only once the moon (or the sun) has fully arrived.
export function initThemeSwitch() {
  const control = document.querySelector('#theme-switch');
  if (!control) return;
  placeTab();
  new ResizeObserver(placeTab).observe(document.querySelector('.site-shell'));
  const label = dark => control.setAttribute('aria-label', dark ? 'Тёмная тема включена' : 'Тёмная тема выключена');
  control.setAttribute('aria-checked', String(isDark())); label(isDark());
  let busy = false;
  control.addEventListener('click', () => {
    if (busy) return;
    busy = true;
    const dark = !isDark();
    control.setAttribute('aria-checked', String(dark)); label(dark);
    const knob = control.querySelector('.theme-switch-knob');
    let started = false;
    const start = () => { if (started) return; started = true; switchTheme(); setTimeout(() => { busy = false; }, TRANSITION_MS); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) start();
    else {
      const onEnd = e => { if (e.propertyName === 'transform') { knob.removeEventListener('transitionend', onEnd); start(); } };
      knob.addEventListener('transitionend', onEnd); setTimeout(() => { knob.removeEventListener('transitionend', onEnd); start(); }, 700);
    }
  });
}
