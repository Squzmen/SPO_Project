import { installSelects, dateTime } from '/components.js?v=3';
import { editPage } from '/editor.js?v=2';
import { surveyPage, summaryPage } from '/respond.js?v=4';
import { resultBlocks, formatAnswer } from '/results-view.js?v=2';
import { installBrandAnimation } from '/brand-animation.js?v=9';
import { accountPage } from '/account.js?v=1';
import { apiDocsPage } from '/docs.js?v=3';
import { adminPage } from '/admin.js?v=4';
import { startAnalytics, trackScreen, trackRequest, trackError } from '/analytics.js?v=1';
import { beginTransition, finishTransition } from '/page-transition.js?v=21';
import { initThemeSwitch } from '/theme.js?v=12';
import { errorPage } from '/error-page.js?v=5';
const devLogin = document.querySelector('meta[name="dev-login"]') ? await import('/dev-login.js?v=2').catch(() => null) : null; // DEV-LOGIN
const app=document.querySelector('#app'), nav=document.querySelector('#nav');
// returnTo remembers the page that led to sign-in, so authentication does not lose the user's place.
let user=null,categories=[],dirty=false,renderId=0,returnTo='#/',shownPath=null;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statuses={draft:'Черновик',published:'Опубликован',closed:'Закрыт'};
const STOPPED={deadline:'Срок истёк',limit:'Лимит достигнут',hidden:'Скрыт модератором'};
async function api(path, method = 'GET', data) {
  try {
    const response = await fetch('/api/v1' + path, {
      method,
      headers: { Accept: 'application/json', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body?.detail || 'Ошибка запроса'), { questionId: body?.questionId, status: response.status });
    trackRequest(path, method);
    return body;
  } catch (error) {
    if (!/^\/(session|users|password-resets)$/.test(path)) trackError();
    throw error;
  }
}
function toast(message){const el=document.querySelector('#toast');el.textContent=message;el.classList.add('visible');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('visible'),4000);}
function navigation(){nav.innerHTML=`<a href="#/all" class="${location.hash.startsWith('#/all')?'active':''}">Все опросы</a>${user?`<a href="#/mine" class="${location.hash.startsWith('#/mine')?'active':''}">Мои опросы</a>${user.role==='admin'?`<a href="#/admin" class="${location.hash.startsWith('#/admin')?'active':''}" title="Администрирование">Админка</a>`:''}<a href="#/account" class="user ${location.hash.startsWith('#/account')?'active':''}" title="Профиль и доступ к API">${esc(user.name)}</a><button id="logout" class="text-button">Выйти</button>`:`<a href="#/login">Войти</a><a class="button" href="#/register">Создать аккаунт</a>`}`;document.querySelector('#logout')?.addEventListener('click',async()=>{try{await api('/session','DELETE');user=null;location.hash='#/';route();}catch(e){toast(e.message);}});}
const categoryOptions=selected=>categories.map(c=>`<option ${c===selected?'selected':''}>${esc(c)}</option>`).join('');
function card(s,mine){return `<article class="card"><div class="card-top"><span class="badge">${esc(s.category)}</span>${mine?`<span class="badge ${s.status==='published'?'green':'orange'}">${statuses[s.status]}</span>${STOPPED[s.closedReason]?`<span class="badge orange">${STOPPED[s.closedReason]}</span>`:''}`:``}</div><h3><a href="#/survey/${s.id}">${esc(s.title)}</a></h3><p>${esc(s.description||'Поделитесь своим мнением — каждый ответ важен.')}</p><div class="card-meta"><span><span aria-hidden="true">▤</span> ${s.questionCount} вопр.</span><span><span aria-hidden="true">◷</span> ~${Math.max(1,Math.ceil(s.questionCount*.5))} мин.</span><span><span aria-hidden="true">◉</span> ${s.responseCount} отв.</span></div><div class="card-bottom"><span>${esc(s.author)}</span><a href="#/survey/${s.id}">${mine?'Открыть':'Пройти опрос'} →</a></div>${mine?`<div class="card-actions"><a class="button secondary" href="#/edit/${s.id}">Редактор</a><a class="button secondary" href="#/results/${s.id}">Результаты</a><button class="secondary" data-status="${s.status==='published'?'closed':'published'}" data-id="${s.id}">${s.status==='published'?'Закрыть':'Опубликовать'}</button><button class="text-button" data-copy="${s.id}">Копия</button><button class="text-button" data-delete="${s.id}">Удалить</button></div>`:''}</article>`;}
const hero=()=>`<section class="hero"><div><div class="eyebrow"><span class="status-light"></span> Лаборатория мнений / 001</div><h1>ЕСТЬ ВОПРОС.<br><span>БУДЕТ ОТВЕТ.</span></h1><p>Создавайте опросы, делитесь идеями и находите ответы.<br> А чтобы высказать своё мнение, регистрация не нужна.</p><a class="button" href="${user?'#/new':'#/register'}">＋ Создать опрос</a></div><div class="hero-art" aria-hidden="true"><div class="sheet sheet-back"></div><div class="sheet"><div class="art-label">Что вдохновляет вас?</div><div class="art-line long"></div><div class="art-row selected"><i></i>Новые впечатления</div><div class="art-row"><i></i>Интересные люди</div><div class="art-row"><i></i>Любимое дело</div></div><div class="art-chip"><b>✓</b> Ваше мнение важно</div></div></section>`;
async function home(version){
  const result=await api('/surveys?'+new URLSearchParams({limit:4,sort:'newest'}));
  if(version!==renderId)return;
  app.innerHTML=`${hero()}<div class="section-head"><div><h2>Последние опросы</h2><p class="muted">Свежие вопросы от авторов</p></div></div>${result.items.length?`<div class="grid home-grid">${result.items.map(s=>card(s,false)).join('')}</div>`:`<div class="empty"><div class="empty-icon">▤</div><h3>Здесь появятся опросы</h3><p>Создайте первый опрос и пригласите людей поделиться мнением.</p><a class="button" href="${user?'#/new':'#/register'}">Создать опрос</a></div>`}<div class="catalog-cta"><a class="button" href="#/all">Смотреть все опросы</a></div>`;
}
function confirmAction(title,text,label,action){const d=document.querySelector('#confirm');d.querySelector('h2').textContent=title;d.querySelector('p').textContent=text;const ok=document.querySelector('#confirm-delete');ok.textContent=label;document.querySelector('#cancel-delete').onclick=()=>d.close();ok.onclick=async()=>{ok.disabled=true;try{await action();d.close();}catch(e){toast(e.message);}finally{ok.disabled=false;}};d.showModal();}
function bindMineActions(scope){
  scope.querySelectorAll('[data-status]').forEach(b=>b.onclick=async()=>{try{await api(`/surveys/${b.dataset.id}`,'PATCH',{status:b.dataset.status});toast('Статус опроса обновлён');route();}catch(e){toast(e.message);}});
  scope.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>confirmAction('Удалить опрос?','Все вопросы и собранные ответы будут удалены без возможности восстановления.','Удалить',async()=>{await api('/surveys/'+b.dataset.delete,'DELETE');toast('Опрос удалён');route();}));
  scope.querySelectorAll('[data-copy]').forEach(b=>b.onclick=async()=>{try{const copy=await api(`/surveys/${b.dataset.copy}/copies`,'POST');location.hash='#/edit/'+copy.id;}catch(e){toast(e.message);}});
}
async function catalog(mine,params,version){
  if(mine&&!user){location.hash='#/login';return;}
  const q=params.get('q')||'',category=params.get('category')||'',sort=['popular','oldest'].includes(params.get('sort'))?params.get('sort'):'newest';
  const base=new URLSearchParams({...(mine?{owner:'me'}:{}),q,category,sort,limit:30});
  const result=await api('/surveys?'+base);
  if(version!==renderId)return;
  const heading=mine?'Мои опросы':'Все опросы';
  const cards=result.items.length?`<div class="grid catalog-grid" id="catalog-grid">${result.items.map(s=>card(s,mine)).join('')}</div>`:`<div class="empty"><div class="empty-icon">▤</div><h3>${q||category?'Ничего не нашлось':mine?'Начните с первого вопроса':'Здесь появятся опросы'}</h3><p>${q||category?'Попробуйте другое название или категорию.':'Создайте опрос на интересную тему.'}</p><a class="button" href="${q||category?(mine?'#/mine':'#/all'):user?'#/new':'#/register'}">${q||category?'Сбросить фильтры':'Создать первый опрос'}</a></div>`;
  app.innerHTML=`<section class="catalog-top"><div><div class="eyebrow">${mine?'Личный кабинет / опросы':'Каталог / исследуйте'}</div><h1 class="page-title">${heading}</h1><p class="muted">${mine?'Управляйте вопросами и смотрите результаты':'Выбирайте тему и делитесь своим мнением'}</p></div>${mine?'<a class="button" href="#/new">＋ Создать опрос</a>':`<span class="catalog-count">Найдено: ${result.total}</span>`}</section>
  <form class="filters" id="search"><label class="search"><span aria-hidden="true">⌕</span><input aria-label="Поиск по названию" name="q" placeholder="Найти опрос по названию…" value="${esc(q)}"></label><select name="category" aria-label="Категория"><option value="">Все категории</option>${categoryOptions(category)}</select><select name="sort" aria-label="Сортировка"><option value="newest" ${sort==='newest'?'selected':''}>Сначала новые</option><option value="oldest" ${sort==='oldest'?'selected':''}>Сначала старые</option><option value="popular" ${sort==='popular'?'selected':''}>По популярности</option></select><button type="submit">Найти</button></form>
  <div class="chips"><button class="chip ${!category?'active':''}" data-category="">Все темы</button>${categories.map(c=>`<button class="chip ${c===category?'active':''}" data-category="${esc(c)}">${esc(c)}</button>`).join('')}</div>${cards}<div class="load-more-wrap">${result.page<result.pages?'<button id="load-more" type="button">Загрузить ещё 30 опросов</button>':''}</div>`;
  const update=(cat=category,order=sort)=>{const search=new URLSearchParams({q:document.querySelector('[name=q]').value,category:cat,sort:order});const hash=(mine?'#/mine':'#/all')+'?'+search;if(location.hash===hash)route();else location.hash=hash;};
  document.querySelector('#search').onsubmit=e=>{e.preventDefault();update(e.target.category.value,e.target.sort.value);};
  document.querySelector('[name=category]').onchange=e=>update(e.target.value,document.querySelector('[name=sort]').value);
  document.querySelector('[name=sort]').onchange=e=>update(document.querySelector('[name=category]').value,e.target.value);
  document.querySelectorAll('[data-category]').forEach(b=>b.onclick=()=>update(b.dataset.category,document.querySelector('[name=sort]').value));
  if(mine)bindMineActions(app);
  const more=document.querySelector('#load-more');let loaded=1;
  if(more)more.onclick=async()=>{
    more.disabled=true;more.textContent='Загрузка…';
    try{
      const next=await api('/surveys?'+new URLSearchParams({...Object.fromEntries(base),page:String(loaded+1)}));
      if(version!==renderId)return;
      const grid=document.querySelector('#catalog-grid');
      if(grid){const fragment=document.createElement('div');fragment.innerHTML=next.items.map(s=>card(s,mine)).join('');if(mine)bindMineActions(fragment);while(fragment.firstChild)grid.append(fragment.firstChild);}
      loaded++;if(loaded>=next.pages)more.remove();else{more.disabled=false;more.textContent='Загрузить ещё 30 опросов';}
    }catch(e){more.disabled=false;more.textContent='Загрузить ещё 30 опросов';toast(e.message);}
  };
}
function authPage(register,params=new URLSearchParams()){app.innerHTML=`<section class="auth"><div class="eyebrow">${register?'Ваши вопросы начинаются здесь':'Рады видеть вас снова'}</div><h1 class="page-title">${register?'Создать аккаунт':'Войти в Опросник'}</h1><p class="muted">${register?'Собирайте мнения и узнавайте свою аудиторию.':'Продолжайте создавать и исследовать.'}</p><form id="auth-form"><div id="form-error" role="alert"></div>${register?'<label class="field"><span>Как вас зовут</span><input name="name" required maxlength="80" autocomplete="name" placeholder="Ваше имя"></label>':''}<label class="field"><span>Email</span><input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com" value="${esc(params.get('email')||'')}"></label><label class="field"><span>Пароль</span><input name="password" type="password" required minlength="8" maxlength="128" autocomplete="${register?'new-password':'current-password'}" placeholder="Не менее 8 символов"></label><button type="submit">${register?'Зарегистрироваться':'Войти'} →</button></form>${register?'':'<p class="auth-reset" hidden><a id="reset-link" href="#/reset">Забыли пароль? Восстановить доступ</a></p>'}<p class="auth-switch">${register?'Уже есть аккаунт? <a href="#/login">Войти</a>':'Нет аккаунта? <a href="#/register">Регистрация</a>'}</p></section>`;const form=document.querySelector('#auth-form'),afterAuth=u=>{user=u;location.hash=returnTo&&returnTo!=='#/'?returnTo:'#/mine';};
  form.onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{const result=await api(register?'/users':'/session','POST',Object.fromEntries(new FormData(e.target)));afterAuth(result.user);}catch(err){document.querySelector('#form-error').innerHTML=`<p class="error">${esc(err.message)}</p>`;}finally{b.disabled=false;}};
  // The recovery link appears as soon as anything is typed: that is when a user discovers they forgot the password.
  const reset=document.querySelector('.auth-reset');
  if(reset){const sync=()=>{reset.hidden=!(form.email.value||form.password.value);document.querySelector('#reset-link').href='#/reset?'+new URLSearchParams({email:form.email.value.trim()});};form.addEventListener('input',sync);sync();}
  if(!register)devLogin?.mountDevLogin(document.querySelector('.auth'),{api,toast,onLogin:afterAuth}); // DEV-LOGIN
}
function resetPage(params){
  app.innerHTML=`<section class="auth"><div class="eyebrow">Восстановление доступа</div><h1 class="page-title">Новый пароль</h1><p class="notice reset-notice">Так как проект учебный, то и восстановление происходит в ИМИТАЦИОННОМ формате</p><p class="muted">В настоящем сервисе на почту пришла бы одноразовая ссылка. Здесь достаточно указать email аккаунта и дважды ввести новый пароль. Все устройства выйдут из аккаунта.</p><form id="reset-form"><div id="form-error" role="alert"></div><label class="field"><span>Email для входа</span><input name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com" value="${esc(params.get('email')||'')}"></label><label class="field"><span>Новый пароль</span><input name="newPassword" type="password" required minlength="8" maxlength="128" autocomplete="new-password" placeholder="Не менее 8 символов"></label><label class="field"><span>Повторите новый пароль</span><input name="repeatPassword" type="password" required minlength="8" maxlength="128" autocomplete="new-password"></label><button type="submit">Сохранить пароль →</button></form><p class="auth-switch">Вспомнили пароль? <a href="#/login">Войти</a></p></section>`;
  document.querySelector('#reset-form').onsubmit=async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target)),error=document.querySelector('#form-error'),b=e.target.querySelector('button');
    if(data.newPassword!==data.repeatPassword){error.innerHTML='<p class="error">Пароли не совпадают.</p>';return;}
    b.disabled=true;try{await api('/password-resets','POST',data);toast('Пароль изменён. Войдите с новым паролем.');location.hash='#/login?'+new URLSearchParams({email:data.email});}catch(err){error.innerHTML=`<p class="error">${esc(err.message)}</p>`;}finally{b.disabled=false;}};
}
async function responsesSection(s,page=1){
  const box=document.querySelector('#responses');if(!box)return;
  const list=await api(`/surveys/${s.id}/responses?`+new URLSearchParams({page,limit:10}));
  box.innerHTML=!list.total?'<p class="muted">Анкет пока нет.</p>':`${list.items.map(r=>`<article class="panel response-card"><div class="question-head"><span class="badge">Анкета № ${r.id}</span><span class="muted">${esc(r.created)} UTC</span><button type="button" class="text-button" data-remove-response="${r.id}" aria-label="Удалить анкету ${r.id}">Удалить</button></div><dl class="response-answers">${s.questions.filter(q=>q.type!=='section').map((q,i)=>`<dt>${i+1}. ${esc(q.title)}</dt><dd>${esc(formatAnswer(q,r.answers[q.id]))}</dd>`).join('')}</dl></article>`).join('')}<div class="actions pager"><button type="button" class="secondary" data-page="${page-1}" ${page<=1?'disabled':''}>← Новее</button><span class="muted">Страница ${list.page} из ${list.pages}</span><button type="button" class="secondary" data-page="${page+1}" ${page>=list.pages?'disabled':''}>Старее →</button></div>`;
  box.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>responsesSection(s,+b.dataset.page).catch(e=>toast(e.message)));
  box.querySelectorAll('[data-remove-response]').forEach(b=>b.onclick=()=>confirmAction('Удалить анкету?','Ответы этой анкеты исчезнут из результатов. Используйте для спама и тестовых ответов.','Удалить',async()=>{await api(`/surveys/${s.id}/responses/${b.dataset.removeResponse}`,'DELETE');toast('Анкета удалена');route();}));
}
async function resultsPage(id,version){const {survey:s,results}=await api(`/surveys/${id}/results`);if(version!==renderId)return;const file=(path,format,label)=>`<a class="button secondary" href="/api/v1/surveys/${id}/${path}?format=${format}" download="opros-${id}-${path}.${format}">${label}</a>`;app.innerHTML=`<div class="narrow"><a href="#/mine" class="back">← Мои опросы</a><h1 class="page-title">Результаты опроса</h1><p class="survey-description">${esc(s.title)}</p><div class="panel"><div class="stat">${s.responseCount}</div><p class="muted">Всего получено ответов${s.maxResponses?` из ${s.maxResponses} допустимых`:''}${s.closesAt?` · приём до ${dateTime(s.closesAt)}`:''}${STOPPED[s.closedReason]?` · ${STOPPED[s.closedReason].toLowerCase()}`:''}</p><div class="actions"><button class="secondary" id="refresh">Обновить</button><a class="button secondary" href="#/survey/${id}">Открыть опрос</a></div><p class="muted export-label">Выгрузка результатов</p><div class="actions">${file('results','csv','Сводка CSV')}${file('responses','csv','Анкеты CSV')}${file('results','json','JSON')}${file('results','xml','XML')}</div></div>${!s.responseCount?'<p class="notice">Ответов пока нет. Поделитесь ссылкой на опубликованный опрос.</p>':''}${resultBlocks(results,s.responseCount)}${s.responseCount?`<div class="section-head"><div><h2>Анкеты участников</h2><p class="muted">Каждая анкета целиком, новые сверху. Спам и тестовые ответы можно удалить.</p></div></div><div id="responses"><p class="muted">Загрузка…</p></div>`:''}</div>`;document.querySelector('#refresh').onclick=()=>route();if(s.responseCount)await responsesSection(s);}
// Navigation counts as "back" when it climbs up the site map (profile → home, survey → my surveys), when the
// browser went back (each history entry keeps its index in history.state) or when an arrow link was used.
const pageLevel=path=>path==='/'?0:/^\/(all|mine|account|admin|api|login|register)$/.test(path)?1:/^\/summary\//.test(path)?3:2;
let historyIndex=typeof history.state?.idx==='number'?history.state.idx:0,maxHistoryIndex=historyIndex,backLinkAt=0;
if(typeof history.state?.idx!=='number')history.replaceState({...(history.state||{}),idx:0},'');
function navDirection(path){
  let idx=history.state?.idx;
  if(typeof idx!=='number'){idx=++maxHistoryIndex;history.replaceState({...(history.state||{}),idx},'');}else maxHistoryIndex=Math.max(maxHistoryIndex,idx);
  const back=idx<historyIndex||performance.now()-backLinkAt<1000||(shownPath!==null&&pageLevel(path)<pageLevel(shownPath));historyIndex=idx;backLinkAt=0;
  return back?'back':'forward';
}
document.addEventListener('click',e=>{if(!e.defaultPrevented&&e.target.closest('a.back'))backLinkAt=performance.now();});
// Shared context for page modules; setDirty drives the unsaved-changes guard.
const ctx=version=>({app,api,esc,toast,user,categories,categoryOptions,version,current:()=>renderId,confirmAction,trackError,setDirty:v=>{dirty=v;}});
async function route(){const version=++renderId;const [path,search='']=(location.hash.slice(1)||'/').split('?');if(!['/login','/register','/reset'].includes(path))returnTo=location.hash||'#/';
  // The flip runs only between different pages: filters and pagination within a page change the query, not the path.
  const direction=navDirection(path),transition=shownPath!==null&&shownPath!==path?beginTransition(direction):null;shownPath=path;
  trackScreen(path);
  navigation();
  app.innerHTML = '<div class="empty"><p>Загрузка…</p></div>';
  window.scrollTo(0, 0);
  try {
    await renderPage(path, new URLSearchParams(search), version);
  } catch (error) {
    if (version === renderId) errorPage(app, error, esc);
  }
  if (version === renderId) finishTransition(transition);
}

async function renderPage(path, params, version) {
  const page = ctx(version);
  if (path === '/') return home(version);
  if (path === '/all' || path === '/mine') return catalog(path === '/mine', params, version);
  if (path === '/login' || path === '/register') return authPage(path === '/register', params);
  if (path === '/reset') return resetPage(params);
  if (path === '/admin') return adminPage(page);
  if (path === '/account') return accountPage({ ...page, setUser: value => { user = value; navigation(); } });
  if (path === '/api') return apiDocsPage(page);
  if (path === '/new') return editPage(page, null);
  const resource = path.match(/^\/(edit|survey|summary|results)\/(\d+)$/);
  if (resource) {
    const [, name, id] = resource;
    if (name === 'edit') return editPage(page, id);
    if (name === 'survey') return surveyPage(page, id, version, page.current);
    if (name === 'summary') return summaryPage(page, id, version, page.current);
    return resultsPage(id, version);
  }
  if (['/feedback', '/admin/feedback', '/admin/analytics'].includes(path)) {
    const pages = await import('/engagement.js?v=1');
    if (version !== renderId) return;
    return path === '/feedback' ? pages.feedbackPage(page) : pages.engagementAdmin(page, path.split('/')[2], params);
  }
  throw Object.assign(new Error('Страница не найдена.'), { status: 404 });
}
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#"]');if(a&&dirty){if(!window.confirm('Несохранённые изменения будут потеряны. Продолжить?'))e.preventDefault();else dirty=false;}});
window.addEventListener('hashchange',()=>{dirty=false;route();});
installSelects(app);
initThemeSwitch();
installBrandAnimation(document.querySelector('header .brand-dot'));
startAnalytics();
try{const [me,cats]=await Promise.all([api('/session'),api('/categories')]);user=me.user;categories=cats.items.map(c=>c.name);await route();}catch(e){app.innerHTML=`<div class="empty"><h2>Не удалось подключиться к серверу</h2><p>${esc(e.message)}</p><button id="retry">Повторить</button></div>`;document.querySelector('#retry').onclick=()=>location.reload();}
