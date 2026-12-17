// Administration: users (roles, blocking) and moderation of published surveys.
const STATUS={published:'Опубликован',closed:'Закрыт'};

export async function adminPage({app,api,esc,toast,user,version,current,confirmAction}){
  if(!user){location.hash='#/login';return;}
  if(user.role!=='admin')throw Object.assign(new Error('Раздел доступен только администратору.'),{status:403});
  const state={users:{q:'',page:1},surveys:{q:'',page:1,filter:''}};
  const stats=await api('/admin/stats');
  if(version!==current())return;
  app.innerHTML=`<div class="narrow admin">
    <section class="catalog-top"><div><div class="eyebrow">Администрирование / модерация</div><h1 class="page-title">Админ-панель</h1><p class="muted">Блокировка пользователей и скрытие опросов. Черновики авторов здесь не показываются.</p></div></section>
    <nav class="actions" aria-label="Разделы администрирования"><a class="button secondary" href="#/admin/feedback">Обращения</a><a class="button secondary" href="#/admin/analytics">Аналитика использования</a></nav>
    <div class="admin-stats">${[['Пользователей',stats.users],['Администраторов',stats.admins],['Заблокировано',stats.blocked],['Опросов',stats.surveys],['Скрыто',stats.hidden],['Анкет',stats.responses]].map(([l,v])=>`<div class="panel"><div class="stat">${v}</div><p class="muted">${l}</p></div>`).join('')}</div>
    <div class="section-head"><div><h2>Пользователи</h2><p class="muted">Блокировка завершает сессии, скрывает опросы пользователя и отключает его токены.</p></div></div>
    <form class="filters" id="user-search"><label class="search"><span aria-hidden="true">⌕</span><input name="q" aria-label="Поиск пользователя" placeholder="Имя или email…"></label><button type="submit">Найти</button></form>
    <div id="admin-users"><p class="muted">Загрузка…</p></div>
    <div class="section-head"><div><h2>Опросы</h2><p class="muted">Скрытый опрос не виден в каталоге и по ссылке и не принимает ответы. Автор видит причину.</p></div></div>
    <div class="chips"><button class="chip active" data-filter="">Все</button><button class="chip" data-filter="hidden">Скрытые</button></div>
    <form class="filters" id="survey-search"><label class="search"><span aria-hidden="true">⌕</span><input name="q" aria-label="Поиск опроса" placeholder="Название опроса…"></label><button type="submit">Найти</button></form>
    <div id="admin-surveys"><p class="muted">Загрузка…</p></div>
  </div>`;
  const pager=(r,kind)=>r.pages>1?`<div class="actions pager"><button type="button" class="secondary" data-${kind}-page="${r.page-1}" ${r.page<=1?'disabled':''}>←</button><span class="muted">Страница ${r.page} из ${r.pages}</span><button type="button" class="secondary" data-${kind}-page="${r.page+1}" ${r.page>=r.pages?'disabled':''}>→</button></div>`:'';
  async function loadUsers(){
    const r=await api('/admin/users?'+new URLSearchParams({q:state.users.q,page:state.users.page,limit:15}));
    const box=document.querySelector('#admin-users');if(!box)return;
    box.innerHTML=!r.total?'<p class="muted">Никого не нашлось.</p>':`<div class="table-scroll" tabindex="0" role="region" aria-label="Пользователи"><table class="rating-table admin-table"><thead><tr><th scope="col">Пользователь</th><th scope="col">Роль</th><th scope="col">Статус</th><th scope="col">Опросов</th><th scope="col">Действия</th></tr></thead><tbody>${r.items.map(u=>{const self=u.id===user.id;return `<tr><th scope="row">${esc(u.name)}<br><code>${esc(u.email)}</code></th><td><span class="badge ${u.role==='admin'?'orange':''}">${u.role==='admin'?'Администратор':'Пользователь'}</span></td><td>${u.blocked?'<span class="badge danger-badge">Заблокирован</span>':'Активен'}</td><td>${u.surveys}</td><td><div class="admin-actions">${self?'<span class="muted">Это вы</span>':`<button type="button" class="text-button" data-role="${u.id}" data-value="${u.role==='admin'?'user':'admin'}" ${u.blocked?'disabled':''}>${u.role==='admin'?'Снять роль администратора':'Сделать администратором'}</button><button type="button" class="text-button" data-block="${u.id}" data-value="${u.blocked?'false':'true'}" data-name="${esc(u.email)}" ${u.role==='admin'?'disabled title="Сначала снимите роль администратора"':''}>${u.blocked?'Разблокировать':'Заблокировать'}</button>`}</div></td></tr>`;}).join('')}</tbody></table></div>${pager(r,'user')}`;
    box.querySelectorAll('[data-user-page]').forEach(b=>b.onclick=()=>{state.users.page=+b.dataset.userPage;loadUsers().catch(e=>toast(e.message));});
    box.querySelectorAll('[data-role]').forEach(b=>b.onclick=async()=>{try{await api('/admin/users/'+b.dataset.role,'PATCH',{role:b.dataset.value});toast('Роль изменена');await reload();}catch(e){toast(e.message);}});
    box.querySelectorAll('[data-block]').forEach(b=>b.onclick=()=>b.dataset.value==='true'
      ?confirmAction('Заблокировать пользователя?',`${b.dataset.name} не сможет войти, его опросы пропадут из каталога, токены API перестанут работать. Данные не удаляются.`,'Заблокировать',async()=>{await api('/admin/users/'+b.dataset.block,'PATCH',{blocked:true});toast('Пользователь заблокирован');await reload();})
      :api('/admin/users/'+b.dataset.block,'PATCH',{blocked:false}).then(()=>{toast('Пользователь разблокирован');return reload();}).catch(e=>toast(e.message)));
  }
  async function loadSurveys(){
    const r=await api('/admin/surveys?'+new URLSearchParams({q:state.surveys.q,page:state.surveys.page,limit:15,...(state.surveys.filter?{filter:state.surveys.filter}:{})}));
    const box=document.querySelector('#admin-surveys');if(!box)return;
    box.innerHTML=!r.total?'<p class="muted">Опросов не найдено.</p>':`<div class="table-scroll" tabindex="0" role="region" aria-label="Опросы"><table class="rating-table admin-table"><thead><tr><th scope="col">Опрос</th><th scope="col">Автор</th><th scope="col">Статус</th><th scope="col">Анкет</th><th scope="col">Модерация</th></tr></thead><tbody>${r.items.map(s=>`<tr><th scope="row"><a href="#/survey/${s.id}">${esc(s.title)}</a></th><td>${esc(s.author)}<br><code>${esc(s.authorEmail)}</code>${s.authorBlocked?'<br><span class="badge danger-badge">Автор заблокирован</span>':''}</td><td>${STATUS[s.status]||esc(s.status)}</td><td>${s.responseCount}</td><td><div class="admin-actions">${s.hiddenReason?`<span class="badge danger-badge">Скрыт</span><p class="muted">${esc(s.hiddenReason)}</p><button type="button" class="text-button" data-unhide="${s.id}">Вернуть в каталог</button>`:`<form class="hide-form" data-hide="${s.id}"><input name="reason" required maxlength="300" aria-label="Причина скрытия опроса ${esc(s.title)}" placeholder="Причина скрытия"><button type="submit" class="secondary">Скрыть</button></form>`}<button type="button" class="text-button" data-delete-survey="${s.id}" data-title="${esc(s.title)}">Удалить</button></div></td></tr>`).join('')}</tbody></table></div>${pager(r,'survey')}`;
    box.querySelectorAll('[data-survey-page]').forEach(b=>b.onclick=()=>{state.surveys.page=+b.dataset.surveyPage;loadSurveys().catch(e=>toast(e.message));});
    box.querySelectorAll('[data-hide]').forEach(f=>f.onsubmit=async e=>{e.preventDefault();try{await api('/admin/surveys/'+f.dataset.hide,'PATCH',{hiddenReason:f.reason.value});toast('Опрос скрыт');await reload();}catch(err){toast(err.message);}});
    box.querySelectorAll('[data-unhide]').forEach(b=>b.onclick=async()=>{try{await api('/admin/surveys/'+b.dataset.unhide,'PATCH',{hiddenReason:null});toast('Опрос возвращён');await reload();}catch(e){toast(e.message);}});
    box.querySelectorAll('[data-delete-survey]').forEach(b=>b.onclick=()=>confirmAction('Удалить чужой опрос?',`«${b.dataset.title}» и все его ответы будут удалены без возможности восстановления. Автор увидит запись об этом в журнале. Если достаточно убрать опрос из каталога — скройте его.`,'Удалить',async()=>{await api('/surveys/'+b.dataset.deleteSurvey,'DELETE');toast('Опрос удалён');await reload();}));
  }
  async function reload(){
    const s=await api('/admin/stats');
    document.querySelectorAll('.admin-stats .stat').forEach((el,i)=>{el.textContent=[s.users,s.admins,s.blocked,s.surveys,s.hidden,s.responses][i];});
    await Promise.all([loadUsers(),loadSurveys()]);
  }
  document.querySelector('#user-search').onsubmit=e=>{e.preventDefault();state.users={q:e.target.q.value,page:1};loadUsers().catch(err=>toast(err.message));};
  document.querySelector('#survey-search').onsubmit=e=>{e.preventDefault();Object.assign(state.surveys,{q:e.target.q.value,page:1});loadSurveys().catch(err=>toast(err.message));};
  document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('active',x===b));Object.assign(state.surveys,{filter:b.dataset.filter,page:1});loadSurveys().catch(e=>toast(e.message));});
  await Promise.all([loadUsers(),loadSurveys()]);
}
