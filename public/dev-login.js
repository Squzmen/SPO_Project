// DEV-LOGIN: quick sign-in panel for local testing, shown under the login form.
// Removal: delete this file, dev-login.css, src/dev-accounts.js and every line marked DEV-LOGIN.
// Keep in sync with DEV_ACCOUNTS in src/dev-accounts.js.
const ACCOUNTS=[
  {title:'Администратор',email:'admin@opros.test',password:'admin-test-2026',hint:'Пользователи, модерация опросов'},
  {title:'Автор',email:'author@opros.test',password:'author-test-2026',hint:'Есть опубликованный опрос с ответами'},
  {title:'Пользователь',email:'user@opros.test',password:'user-test-2026',hint:'Обычный аккаунт без опросов'},
];

export function mountDevLogin(anchor,{api,onLogin,toast}){
  // Inserted before the dark theme, whose recolored copies of these rules must come later to win.
  if(!document.querySelector('link[href^="/dev-login.css"]')){const link=Object.assign(document.createElement('link'),{rel:'stylesheet',href:'/dev-login.css?v=1'});const dark=document.querySelector('link[href^="/theme-dark.css"]');if(dark)dark.before(link);else document.head.append(link);}
  const panel=document.createElement('section');
  panel.className='dev-login';panel.setAttribute('aria-labelledby','dev-login-title');
  panel.innerHTML=`<div class="dev-login-tag">Для тестирования</div>
    <h2 id="dev-login-title">Быстрый вход в тестовые аккаунты</h2>
    <p>Панель нужна только для локальной проверки ролей. Пароли аккаунтов восстанавливаются при каждом запуске сервера. Отключение: <code>DEV_LOGIN=off</code>.</p>
    <div class="dev-login-grid">${ACCOUNTS.map((a,i)=>`<button type="button" class="secondary dev-login-account" data-dev-account="${i}"><strong>${a.title}</strong><code>${a.email}</code><small>${a.hint}</small></button>`).join('')}</div>`;
  anchor.after(panel);
  panel.querySelectorAll('[data-dev-account]').forEach(b=>b.onclick=async()=>{
    const a=ACCOUNTS[+b.dataset.devAccount];b.disabled=true;
    try{const result=await api('/session','POST',{email:a.email,password:a.password});onLogin(result.user);}
    catch(e){toast(`${e.message} Перезапустите сервер, чтобы восстановить тестовые аккаунты.`);}
    finally{b.disabled=false;}
  });
}
