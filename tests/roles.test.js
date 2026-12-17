import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const temp=mkdtempSync(join(tmpdir(),'oprosnik-roles-'));
process.env.DB_PATH=join(temp,'test.db');process.env.NODE_ENV='test';process.env.RATE_LIMIT_AUTH='1000';
const {server}=await import('../server.js');
const {run,one}=await import('../src/store.js');
let base;
before(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;});
after(async()=>{await new Promise(resolve=>server.close(resolve));try{rmSync(temp,{recursive:true,force:true});}catch{/* Windows keeps SQLite open until exit. */}});
async function request(path,method='GET',data,cookie,extra={}){
  const r=await fetch(base+'/api/v1'+path,{method,headers:{...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(cookie?(cookie.startsWith('opr_')?{Authorization:'Bearer '+cookie}:{Cookie:cookie}):{}),...extra},body:data===undefined?undefined:JSON.stringify(data)});
  const text=await r.text();let body=text;try{body=JSON.parse(text);}catch{/* empty */}
  return {status:r.status,body,headers:r.headers,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
const register=async(name,email,password='test-password-123')=>(await request('/users','POST',{name,email,password})).cookie;
const survey=(extra={})=>({title:'Правила',category:'other',questions:[{title:'Выбор',type:'radio',required:true,options:['Да','Нет']}],...extra});
async function published(cookie,extra){const {id}=(await request('/surveys','POST',survey(extra),cookie)).body;await request('/surveys/'+id,'PATCH',{status:'published'},cookie);return (await request('/surveys/'+id,'GET',undefined,cookie)).body;}
const answer=s=>({answers:{[s.questions[0].id]:s.questions[0].options[0].id}});

test('Trusted proxy: client address comes from X-Forwarded-For only when enabled',async()=>{
  const send=(ip)=>request('/session','POST',{email:'nobody@example.com',password:'whatever-123'},undefined,{'X-Forwarded-For':ip});
  const first=await send('203.0.113.1'),same=await send('203.0.113.2');
  assert.equal(Number(same.headers.get('ratelimit-remaining')),Number(first.headers.get('ratelimit-remaining'))-1,'without TRUST_PROXY the header is ignored');
  process.env.TRUST_PROXY='true';
  const a=await send('198.51.100.7'),b=await send('198.51.100.8'),a2=await send('10.0.0.1, 198.51.100.7');
  assert.equal(a.headers.get('ratelimit-remaining'),b.headers.get('ratelimit-remaining'),'different clients get separate buckets');
  assert.equal(Number(a2.headers.get('ratelimit-remaining')),Number(a.headers.get('ratelimit-remaining'))-1,'the last entry identifies the client');
  process.env.TRUST_PROXY='10.9.9.9';
  const c=await send('192.0.2.50'),d=await send('192.0.2.51');
  assert.equal(Number(d.headers.get('ratelimit-remaining')),Number(c.headers.get('ratelimit-remaining'))-1,'an untrusted peer cannot choose its address');
  delete process.env.TRUST_PROXY;
});

test('Administrator: roles, blocking, moderation and deletion',async()=>{
  const admin=await register('Админ','admin@example.com'),author=await register('Автор','author@example.com'),other=await register('Другой','other@example.com');
  run("UPDATE users SET role='admin' WHERE email='admin@example.com'");
  assert.equal((await request('/session','GET',undefined,admin)).body.user.role,'admin');
  assert.equal((await request('/admin/users','GET',undefined,author)).status,403);
  assert.equal((await request('/admin/users')).status,401);
  const token=(await request('/users/me/tokens','POST',{name:'t',scopes:['surveys:read']},admin)).body.token;
  assert.equal((await request('/admin/users','GET',undefined,token)).status,403,'tokens never act as administrator');
  const s=await published(author);
  const users=(await request('/admin/users?q='+encodeURIComponent('АВТОР'),'GET',undefined,admin)).body;
  assert.equal(users.total,1);const authorId=users.items[0].id;assert.equal(users.items[0].surveys,1);
  const me=one("SELECT id FROM users WHERE email='admin@example.com'").id;
  assert.equal((await request('/admin/users/'+me,'PATCH',{blocked:true},admin)).status,409);

  const hidden=await request('/admin/surveys/'+s.id,'PATCH',{hiddenReason:'Реклама'},admin);
  assert.equal(hidden.status,200);assert.equal(hidden.body.closedReason,'hidden');
  assert.equal((await request('/surveys/'+s.id)).status,404);
  assert.equal((await request('/surveys')).body.total,0);
  const own=(await request('/surveys/'+s.id,'GET',undefined,author)).body;assert.equal(own.hiddenReason,'Реклама');
  assert.equal((await request(`/surveys/${s.id}/responses`,'POST',answer(s),author)).status,409);
  assert.equal((await request('/admin/surveys?filter=hidden','GET',undefined,admin)).body.total,1);
  assert.equal((await request('/admin/surveys/'+s.id,'PATCH',{hiddenReason:null},admin)).body.acceptingResponses,true);
  assert.equal((await request('/surveys')).body.total,1);

  assert.equal((await request('/admin/users/'+authorId,'PATCH',{blocked:true},admin)).body.blocked,true);
  assert.equal((await request('/session','GET',undefined,author)).body.user,null,'sessions are ended');
  const login=await request('/session','POST',{email:'author@example.com',password:'test-password-123'});
  assert.equal(login.status,403);assert.equal(login.body.code,'account_blocked');
  assert.equal((await request('/surveys')).body.total,0,'surveys of a blocked author leave the catalogue');
  assert.equal((await request('/surveys/'+s.id,'GET',undefined,other)).status,404);
  assert.equal((await request('/surveys/'+s.id,'GET',undefined,admin)).status,200);
  assert.equal((await request('/admin/users/'+authorId,'PATCH',{blocked:false,role:'admin'},admin)).body.role,'admin');
  assert.equal((await request('/admin/users/'+authorId,'PATCH',{blocked:true},admin)).status,409,'admins must be demoted first');

  assert.equal((await request('/surveys/'+s.id,'DELETE',undefined,other)).status,403);
  assert.equal((await request('/surveys/'+s.id,'DELETE',undefined,admin)).status,204);
  const relogin=(await request('/session','POST',{email:'author@example.com',password:'test-password-123'})).cookie;
  assert.equal((await request('/users/me/events','GET',undefined,relogin)).body.items.find(e=>e.event==='survey_deleted_by_admin').detail,'Правила');
  const stats=(await request('/admin/stats','GET',undefined,admin)).body;assert.equal(stats.admins,2);
});

test('Simulated password reset replaces the password and ends sessions',async()=>{
  const cookie=await register('Забывчивый','forgetful@example.com');
  assert.equal((await request('/password-resets','POST',{email:'forgetful@example.com',newPassword:'brand-new-phrase-9',repeatPassword:'different-phrase-9'})).status,400);
  assert.equal((await request('/password-resets','POST',{email:'missing@example.com',newPassword:'brand-new-phrase-9',repeatPassword:'brand-new-phrase-9'})).status,404);
  assert.equal((await request('/password-resets','POST',{email:'forgetful@example.com',newPassword:'12345678',repeatPassword:'12345678'})).status,400);
  assert.equal((await request('/password-resets','POST',{email:'FORGETFUL@example.com',newPassword:'brand-new-phrase-9',repeatPassword:'brand-new-phrase-9'})).status,204);
  assert.equal((await request('/session','GET',undefined,cookie)).body.user,null);
  assert.equal((await request('/session','POST',{email:'forgetful@example.com',password:'test-password-123'})).status,401);
  const login=await request('/session','POST',{email:'forgetful@example.com',password:'brand-new-phrase-9'});assert.equal(login.status,201);
  assert.ok((await request('/users/me/events','GET',undefined,login.cookie)).body.items.some(e=>e.event==='password_reset'));
  process.env.SIMULATED_RESET='off';
  assert.equal((await request('/password-resets','POST',{email:'forgetful@example.com',newPassword:'brand-new-phrase-9',repeatPassword:'brand-new-phrase-9'})).status,404);
  delete process.env.SIMULATED_RESET;
});

test('Deadline, response limit and data purpose',async()=>{
  const cookie=await register('Сроки','deadline@example.com');
  assert.equal((await request('/surveys','POST',survey({closesAt:'2001-01-01T00:00:00Z'}),cookie)).status,400);
  assert.equal((await request('/surveys','POST',survey({maxResponses:0}),cookie)).status,400);
  assert.equal((await request('/surveys','POST',survey({responseMode:'everyone'}),cookie)).status,400);
  const future=new Date(Date.now()+86_400_000).toISOString();
  const s=await published(cookie,{maxResponses:1,closesAt:future,purpose:'Выбрать время встречи'});
  assert.equal(s.purpose,'Выбрать время встречи');assert.equal(s.closesAt,future);assert.equal(s.acceptingResponses,true);
  assert.equal((await request(`/surveys/${s.id}/responses`,'POST',answer(s))).status,201);
  const full=await request(`/surveys/${s.id}/responses`,'POST',answer(s));assert.equal(full.status,409);assert.match(full.body.detail,/Лимит/);
  assert.equal((await request('/surveys/'+s.id)).body.closedReason,'limit');
  assert.equal((await request('/surveys?q='+encodeURIComponent('правила'))).body.items.some(x=>x.id===s.id),false);
  assert.equal((await request('/surveys/'+s.id,'PATCH',{maxResponses:5},cookie)).body.acceptingResponses,true,'raising the limit reopens collection');
  run('UPDATE surveys SET closes_at=? WHERE id=?',new Date(Date.now()-1000).toISOString(),s.id);
  const late=await request(`/surveys/${s.id}/responses`,'POST',answer(s));assert.equal(late.status,409);assert.match(late.body.detail,/Срок/);
  const stale=(await request('/surveys/'+s.id,'GET',undefined,cookie)).body;
  assert.equal((await request('/surveys/'+s.id,'PATCH',{title:'Можно менять',closesAt:stale.closesAt},cookie)).status,200,'an expired deadline can be resubmitted unchanged');
  const copy=(await request(`/surveys/${s.id}/copies`,'POST',undefined,cookie)).body;assert.equal(copy.closesAt,null);assert.equal(copy.maxResponses,5);
});

test('Repeat protection: one answer per browser or per account',async()=>{
  const author=await register('Защита','repeat@example.com'),voter=await register('Голос','voter@example.com');
  const browser=await published(author,{responseMode:'browser'});
  const first=await request(`/surveys/${browser.id}/responses`,'POST',answer(browser));
  assert.equal(first.status,201);assert.match(first.cookie,/^respondent=[a-f0-9]{32}$/);
  assert.equal((await request('/surveys/'+browser.id,'GET',undefined,first.cookie)).body.viewer.answered,true);
  const again=await request(`/surveys/${browser.id}/responses`,'POST',answer(browser),first.cookie);assert.equal(again.status,409);assert.match(again.body.detail,/уже ответили/);
  assert.equal((await request(`/surveys/${browser.id}/responses`,'POST',answer(browser))).status,201,'another browser may answer');

  const account=await published(author,{responseMode:'account'});
  const anon=(await request('/surveys/'+account.id)).body;assert.equal(anon.viewer.needsLogin,true);
  assert.equal((await request(`/surveys/${account.id}/responses`,'POST',answer(account))).status,401);
  assert.equal((await request(`/surveys/${account.id}/responses`,'POST',answer(account),voter)).status,201);
  assert.equal((await request(`/surveys/${account.id}/responses`,'POST',answer(account),voter)).status,409);
  assert.equal((await request('/surveys/'+account.id,'GET',undefined,voter)).body.viewer.answered,true);
  // Claims carry no response id or timestamp, so they cannot be joined back to the answers.
  const columns=one("SELECT group_concat(name) AS c FROM pragma_table_info('response_claims')").c;
  assert.equal(columns,'survey_id,respondent');
  const list=(await request(`/surveys/${account.id}/responses`,'GET',undefined,author)).body;
  assert.equal(JSON.stringify(list).includes('voter'),false);
});
