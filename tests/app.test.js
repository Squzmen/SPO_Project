import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const temp=mkdtempSync(join(tmpdir(),'oprosnik-test-'));
process.env.DB_PATH=join(temp,'test.db');process.env.NODE_ENV='test';process.env.RATE_LIMIT_AUTH='1000';
const {server,validateSurvey,validateAnswers}=await import('../server.js');
let base;
before(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;});
after(async()=>{await new Promise(resolve=>server.close(resolve));try{rmSync(temp,{recursive:true,force:true});}catch{/* SQLite may keep the temporary file open on Windows until process exit. */}});
async function request(path,method='GET',data,cookie,extra={}){
  const r=await fetch(base+'/api/v1'+path,{method,headers:{...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(cookie?(cookie.startsWith('opr_')?{Authorization:'Bearer '+cookie}:{Cookie:cookie}):{}),...extra},body:data===undefined?undefined:JSON.stringify(data)});
  const text=await r.text();let body=text;try{body=JSON.parse(text);}catch{/* XML, CSV or empty */}
  return {status:r.status,body,headers:r.headers,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
const register=async(name,email)=>(await request('/users','POST',{name,email,password:'test-password-123'})).cookie;
const valid={title:'Тестовый опрос',description:'Описание',category:'Образование',questions:[{title:'Ваш выбор',type:'radio',required:true,options:['Первый','Второй']},{title:'Несколько',type:'checkbox',required:false,options:['А','Б']},{title:'Комментарий',type:'textarea',required:false,options:[]},{title:'Оценка',type:'rating',required:true,options:[]}]};

test('Validation rejects invalid structure and options',()=>{assert.equal(validateSurvey(valid).questions.length,4);assert.throws(()=>validateSurvey({...valid,questions:[]}));assert.throws(()=>validateSurvey({...valid,questions:[{...valid.questions[0],options:['А','А']}]}));assert.throws(()=>validateSurvey({...valid,category:'unknown'}));assert.throws(()=>validateSurvey({...valid,questions:[{title:'test',type:'script'}]}));assert.equal(validateSurvey({...valid,category:'education'}).categoryId,validateSurvey(valid).categoryId);});
test('Answer validation rejects missing required, foreign choices and invalid ratings',()=>{const survey={questions:[{id:1,title:'Выбор',type:'radio',required:true,options:[{id:10}]},{id:2,title:'Оценка',type:'rating',required:false,options:[]}]};assert.throws(()=>validateAnswers(survey,{}));assert.throws(()=>validateAnswers(survey,{1:11}));assert.throws(()=>validateAnswers(survey,{1:10,2:6}));assert.throws(()=>validateAnswers(survey,{1:10,99:'bad'}));assert.deepEqual(validateAnswers(survey,{1:10}),[[1,10],[2,null]]);assert.deepEqual(validateAnswers(survey,{1:'10'}),[[1,10],[2,null]]);});

test('Full lifecycle, anonymous participation, access control, results and deletion',async()=>{
  const owner=await request('/users','POST',{name:'Автор',email:'author@example.com',password:'test-password-123'});assert.equal(owner.status,201);assert.ok(owner.cookie);assert.equal(owner.headers.get('location'),'/api/v1/users/me');
  const other=await register('Другой','other@example.com');
  assert.equal((await request('/session','POST',{email:'author@example.com',password:'incorrect-password'})).status,401);
  assert.equal((await request('/users','POST',{name:'Дубль',email:'AUTHOR@example.com',password:'test-password-123'})).status,409);
  assert.equal((await request('/users','POST',{name:'Слабый',email:'weak@example.com',password:'12345678'})).status,400);
  assert.equal((await request('/surveys','POST',valid)).status,401);
  assert.equal((await request('/surveys','POST',valid,owner.cookie,{Origin:'https://evil.example'})).status,403);
  const created=await request('/surveys','POST',valid,owner.cookie);assert.equal(created.status,201);const id=created.body.id;
  assert.equal(created.headers.get('location'),'/api/v1/surveys/'+id);assert.equal(created.body.questions.length,4);
  assert.equal((await request('/surveys/'+id)).status,404);
  assert.equal((await request('/surveys/'+id+'/results')).status,401);
  assert.equal((await request('/surveys/'+id+'/results','GET',undefined,other)).status,404);
  assert.equal((await request('/surveys?owner=me','GET',undefined,owner.cookie)).body.total,1);
  assert.equal((await request('/surveys?owner=me')).status,401);
  assert.equal((await request('/surveys/'+id,'PUT',{...valid,title:'Новый опрос'},owner.cookie)).status,200);
  const published=await request('/surveys/'+id,'PATCH',{status:'published'},owner.cookie);assert.equal(published.status,200);assert.equal(published.body.status,'published');
  const publicSurvey=(await request('/surveys/'+id)).body;
  assert.equal((await request('/surveys?q='+encodeURIComponent('НОВЫЙ'))).body.total,1);
  assert.equal((await request('/surveys?category='+encodeURIComponent('Работа'))).body.total,0);
  assert.equal((await request('/surveys?category=education')).body.total,1);
  assert.equal((await request('/surveys/'+id,'PUT',valid,other)).status,403);
  assert.equal((await request('/surveys/'+id,'DELETE',undefined,other)).status,403);
  assert.equal((await request('/surveys/'+id+'/results','GET',undefined,other)).status,403);
  assert.equal((await request('/surveys/'+id+'/results')).status,401);
  assert.equal((await request('/surveys/'+id+'/responses','POST',{answers:{}})).status,400);
  const [radio,checkbox,text,rating]=publicSurvey.questions;
  const answers={[radio.id]:radio.options[0].id,[checkbox.id]:checkbox.options.map(o=>o.id),[text.id]:'<script>alert(1)</script>',[rating.id]:4};
  const sent=await request('/surveys/'+id+'/responses','POST',{answers});assert.equal(sent.status,201);assert.match(sent.headers.get('location'),new RegExp(`/surveys/${id}/responses/${sent.body.id}$`));
  assert.equal((await request('/surveys/'+id,'PUT',valid,owner.cookie)).status,409);
  assert.equal((await request('/surveys/'+id,'PATCH',{title:'Переименован после ответов'},owner.cookie)).body.title,'Переименован после ответов');
  const results=(await request('/surveys/'+id+'/results','GET',undefined,owner.cookie)).body;
  assert.equal(results.survey.responseCount,1);assert.equal(results.results[0].counts[0].count,1);assert.equal(results.results[1].counts[1].count,1);assert.equal(results.results[2].texts[0],answers[text.id]);assert.equal(results.results[3].matrix[0].counts[3].count,1);
  const list=(await request(`/surveys/${id}/responses`,'GET',undefined,owner.cookie)).body;
  assert.equal(list.total,1);assert.deepEqual(list.items[0].answers,{[radio.id]:radio.options[0].id,[checkbox.id]:checkbox.options.map(o=>o.id),[text.id]:answers[text.id],[rating.id]:{0:4}});
  assert.equal((await request(`/surveys/${id}/responses/${sent.body.id}`,'GET',undefined,other)).status,403);
  await request('/surveys/'+id,'PATCH',{status:'closed'},owner.cookie);
  assert.equal((await request('/surveys/'+id+'/responses','POST',{answers})).status,409);
  assert.equal((await request('/surveys')).body.total,0);
  assert.equal((await request(`/surveys/${id}/responses/${sent.body.id}`,'DELETE',undefined,owner.cookie)).status,204);
  assert.equal((await request('/surveys/'+id)).body.responseCount,0);
  const removed=await request('/surveys/'+id,'DELETE',undefined,owner.cookie);assert.equal(removed.status,204);assert.equal(removed.body,'');
  assert.equal((await request('/surveys/'+id)).status,404);
  assert.equal((await request('/session','DELETE',undefined,owner.cookie)).status,204);
  assert.equal((await request('/session','GET',undefined,owner.cookie)).body.user,null);
  const login=await request('/session','POST',{email:'author@example.com',password:'test-password-123'});assert.equal(login.status,201);assert.equal(login.body.user.name,'Автор');
});

test('REST conventions: methods, 405, OPTIONS, legacy API and problem details',async()=>{
  const r405=await request('/categories','POST',{});assert.equal(r405.status,405);assert.match(r405.headers.get('allow'),/GET/);
  assert.equal(r405.headers.get('content-type'),'application/problem+json; charset=utf-8');assert.equal(r405.body.status,405);assert.ok(r405.body.requestId);
  const options=await fetch(base+'/api/v1/surveys/1',{method:'OPTIONS'});assert.equal(options.status,204);assert.equal(options.headers.get('allow'),'GET, HEAD, PUT, PATCH, DELETE, OPTIONS');
  const head=await fetch(base+'/api/v1/categories',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal((await fetch(base+'/api/surveys')).status,410);
  assert.equal((await fetch(base+'/api/health')).status,200);
  const index=(await request('/')).body;assert.equal(index.links.surveys,'/api/v1/surveys');
  assert.equal((await request('/surveys','POST','not json',await register('Типы','types@example.com'),{'Content-Type':'text/plain'})).status,403);
});

test('Content negotiation: JSON, XML and CSV responses, form-encoded requests',async()=>{
  const cookie=await register('Форматы','formats@example.com');
  const form=new URLSearchParams({title:'Форма "XML" & CSV',category:'technology','questions[0][title]':'=Выбор','questions[0][type]':'radio','questions[0][required]':'true','questions[0][options][0]':'Да','questions[0][options][1]':'Нет','questions[1][title]':'Шкала','questions[1][type]':'rating','questions[1][required]':'false'});
  const created=await fetch(base+'/api/v1/surveys',{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/x-www-form-urlencoded'},body:form});
  assert.equal(created.status,201);const survey=await created.json();assert.equal(survey.questions[0].required,true);assert.equal(survey.questions[1].required,false);assert.deepEqual(survey.questions[0].options.map(o=>o.label),['Да','Нет']);
  assert.equal((await fetch(base+'/api/v1/surveys',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/x-www-form-urlencoded'},body:form})).status,403);
  await request(`/surveys/${survey.id}`,'PATCH',{status:'published'},cookie);
  const [choice,scale]=survey.questions;
  const answer=await fetch(`${base}/api/v1/surveys/${survey.id}/responses`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:`answers[${choice.id}]=${choice.options[1].id}&answers[${scale.id}][0]=5`});
  assert.equal(answer.status,201);
  const xml=await request(`/surveys/${survey.id}`,'GET',undefined,undefined,{Accept:'application/xml'});
  assert.equal(xml.headers.get('content-type'),'application/xml; charset=utf-8');assert.match(xml.body,/^<\?xml/);assert.match(xml.body,/<title>Форма &quot;XML&quot; &amp; CSV<\/title>/);
  assert.match((await request('/surveys?format=xml')).body,/<surveys><items><item>/);
  const csv=await request(`/surveys/${survey.id}/responses?format=csv`,'GET',undefined,cookie);
  assert.equal(csv.headers.get('content-type'),'text/csv; charset=utf-8');assert.match(csv.headers.get('content-disposition'),/attachment/);
  assert.match(csv.body,/"'=Выбор"/);assert.match(csv.body,/"Нет";"5"/);
  const results=await request(`/surveys/${survey.id}/results`,'GET',undefined,cookie,{Accept:'text/csv'});assert.match(results.body,/"Шкала";"Шкала";"5";"1"/);
  assert.equal((await request('/surveys/'+survey.id,'GET',undefined,undefined,{Accept:'text/csv'})).status,406);
  assert.equal((await request('/categories?format=yaml')).status,406);
  assert.equal((await request('/categories','GET',undefined,undefined,{Accept:'text/html,application/xhtml+xml'})).headers.get('content-type'),'application/json; charset=utf-8');
  const xmlError = await request('/surveys/999999', 'GET', undefined, undefined, { Accept: 'application/xml' });
  assert.equal(xmlError.status, 404);
  assert.match(xmlError.headers.get('content-type'), /^application\/problem\+json/);
  assert.equal(xmlError.body.status, 404);
  assert.equal(xmlError.body.requestId, xmlError.headers.get('x-request-id'));
});

test('Caching and concurrency: ETag, If-None-Match, If-Match',async()=>{
  const cookie=await register('Версии','etag@example.com');
  const {id}=(await request('/surveys','POST',valid,cookie)).body;
  const first=await request('/surveys/'+id,'GET',undefined,cookie);const etag=first.headers.get('etag');assert.ok(etag);
  assert.equal((await request('/surveys/'+id,'GET',undefined,cookie,{'If-None-Match':etag})).status,304);
  assert.equal((await request('/surveys/'+id,'PATCH',{title:'Без конфликта'},cookie,{'If-Match':etag})).status,200);
  assert.equal((await request('/surveys/'+id,'PATCH',{title:'Устаревшая версия'},cookie,{'If-Match':etag})).status,412);
  assert.equal((await request('/surveys/'+id,'DELETE',undefined,cookie,{'If-Match':etag})).status,412);
  assert.equal(first.headers.get('cache-control'),'private, no-store');
  assert.match((await request('/categories')).headers.get('cache-control'),/max-age=3600/);
});

test('API tokens: scopes, session-only management, revocation and CORS',async()=>{
  const cookie=await register('Интеграция','tokens@example.com');
  const other=await register('Чужой','tokens-other@example.com');
  assert.equal((await request('/users/me/tokens','POST',{name:'x',scopes:['admin']},cookie)).status,400);
  const read=(await request('/users/me/tokens','POST',{name:'Чтение',scopes:['surveys:read','results:read'],days:7},cookie));
  assert.equal(read.status,201);assert.match(read.body.token,/^opr_/);assert.deepEqual(read.body.scopes,['surveys:read','results:read']);
  const write=(await request('/users/me/tokens','POST',{name:'Запись',scopes:['surveys:write']},cookie)).body.token;
  const list=(await request('/users/me/tokens','GET',undefined,cookie)).body;assert.equal(list.total,2);assert.ok(list.items.every(t=>!t.token));
  assert.equal((await request('/users/me/tokens','GET',undefined,read.body.token)).status,403);
  assert.equal((await request('/users/me','GET',undefined,read.body.token)).body.email,'tokens@example.com');
  assert.equal((await request('/surveys','POST',valid,read.body.token)).status,403);
  const created=await request('/surveys','POST',valid,write);assert.equal(created.status,201);
  assert.equal((await request('/surveys?owner=me','GET',undefined,write)).status,403);
  assert.equal((await request('/surveys?owner=me','GET',undefined,read.body.token)).body.total,1);
  assert.equal((await request(`/surveys/${created.body.id}/results`,'GET',undefined,read.body.token)).status,200);
  const insufficient=await request(`/surveys/${created.body.id}/results`,'GET',undefined,write);assert.equal(insufficient.status,403);assert.match(insufficient.headers.get('www-authenticate'),/insufficient_scope/);
  assert.equal((await request(`/surveys/${created.body.id}`,'GET',undefined,write)).status,404);
  assert.equal((await request('/surveys','POST',valid,'opr_invalid')).status,401);
  process.env.CORS_ORIGINS='https://partner.example';
  const preflight=await fetch(base+'/api/v1/surveys',{method:'OPTIONS',headers:{Origin:'https://partner.example','Access-Control-Request-Method':'POST'}});
  assert.equal(preflight.headers.get('access-control-allow-origin'),'https://partner.example');assert.match(preflight.headers.get('access-control-allow-headers'),/Authorization/);
  assert.equal((await request('/surveys','POST',valid,write,{Origin:'https://partner.example'})).status,201);
  assert.equal((await request('/surveys','POST',valid,cookie,{Origin:'https://partner.example'})).status,401);
  assert.equal((await request('/surveys','POST',valid,write,{Origin:'https://evil.example'})).status,403);
  delete process.env.CORS_ORIGINS;
  assert.equal((await request('/users/me/tokens/'+read.body.id,'DELETE',undefined,other)).status,404);
  assert.equal((await request('/users/me/tokens/'+read.body.id,'DELETE',undefined,cookie)).status,204);
  assert.equal((await request('/surveys?owner=me','GET',undefined,read.body.token)).status,401);
  const events=(await request('/users/me/events','GET',undefined,cookie)).body.items.map(e=>e.event);
  assert.deepEqual(events.slice(0,3),['token_revoked','token_created','token_created']);
});

test('Account security: lockout, password change, profile and account deletion',async()=>{
  const cookie=await register('Аккаунт','account@example.com');
  for(let i=0;i<5;i++)assert.equal((await request('/session','POST',{email:'account@example.com',password:'wrong-password-'+i})).status,401);
  const locked=await request('/session','POST',{email:'account@example.com',password:'test-password-123'});assert.equal(locked.status,429);assert.ok(locked.headers.get('retry-after'));
  for(let i=0;i<5;i++)await request('/session','POST',{email:'ghost@example.com',password:'wrong-password-'+i});
  assert.equal((await request('/session','POST',{email:'ghost@example.com',password:'wrong-password'})).status,429);
  assert.equal((await request('/users/me','PATCH',{name:'Новое имя'},cookie)).body.name,'Новое имя');
  assert.equal((await request('/users/me/password','PUT',{currentPassword:'bad',newPassword:'another-password-456'},cookie)).status,403);
  assert.equal((await request('/users/me/password','PUT',{currentPassword:'test-password-123',newPassword:'another-password-456'},cookie)).status,204);
  assert.equal((await request('/session','GET',undefined,cookie)).body.user.name,'Новое имя');
  const {id}=(await request('/surveys','POST',valid,cookie)).body;
  assert.equal((await request('/users/me','DELETE',{password:'test-password-123'},cookie)).status,403);
  assert.equal((await request('/users/me','DELETE',{password:'another-password-456'},cookie)).status,204);
  assert.equal((await request('/session','GET',undefined,cookie)).body.user,null);
  assert.equal((await request('/surveys/'+id)).status,404);
});

test('Rate limit headers, metrics and health',async()=>{
  const r=await request('/session','POST',{email:'nobody@example.com',password:'whatever-123'});
  assert.ok(Number(r.headers.get('ratelimit-limit'))>0);assert.ok(r.headers.get('ratelimit-remaining')!==null);
  const metrics=await fetch(base+'/api/v1/metrics');assert.equal(metrics.status,200);
  const text=await metrics.text();assert.match(text,/opros_http_requests_total\{method="GET",route="\/surveys\/:id",status="200"\}/);assert.match(text,/opros_entities\{kind="users"\}/);
  process.env.METRICS_TOKEN='secret-metrics-token';
  assert.equal((await fetch(base+'/api/v1/metrics')).status,403);
  assert.equal((await fetch(base+'/api/v1/metrics',{headers:{Authorization:'Bearer secret-metrics-token'}})).status,200);
  delete process.env.METRICS_TOKEN;
  const health=(await request('/health')).body;assert.equal(health.status,'ok');assert.equal(health.schemaVersion,6);
});

test('Static frontend and security headers',async()=>{const r=await fetch(base);assert.equal(r.status,200);assert.match(await r.text(),/lang="ru"/);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal(r.headers.get('x-frame-options'),'DENY');assert.equal((await fetch(base+'/server.js')).status,404);assert.equal((await fetch(base+'/src/api.js')).status,404);for(const asset of ['/account.js','/docs.js','/pages.css','/editor.js','/respond.js','/results-view.js','/admin.js'])assert.equal((await fetch(base+asset)).status,200);});

test('Rating matrix validates scale, custom labels, rows and required/optional selections',()=>{
  const rating={labels:['Плохо','Средне','Хорошо'],rows:['Материал','Практика']};
  const question={title:'Оцените курс',type:'rating',required:true,rating};
  const data={...valid,questions:[question]};
  assert.deepEqual(validateSurvey(data).questions[0].rating,rating);
  for(const bad of [{...rating,labels:['1']},{...rating,labels:Array.from({length:11},(_,i)=>String(i))},{...rating,labels:['Да','Да']},{...rating,rows:[]},{...rating,rows:['']},{...rating,rows:['А','А']},{...rating,rows:Array.from({length:21},(_,i)=>String(i))}])assert.throws(()=>validateSurvey({...data,questions:[{...question,rating:bad}]}));
  const survey={questions:[{...question,id:1}]};
  assert.throws(()=>validateAnswers(survey,{1:{}}));
  assert.throws(()=>validateAnswers(survey,{1:{0:2}}));
  assert.throws(()=>validateAnswers(survey,{1:{0:1,1:4}}));
  assert.throws(()=>validateAnswers(survey,{1:{0:1,1:2,2:3}}));
  assert.throws(()=>validateAnswers(survey,{1:{0:'1.5',1:2}}));
  assert.throws(()=>validateAnswers(survey,{1:2}));
  assert.deepEqual(validateAnswers(survey,{1:{0:3,1:2}}),[[1,{0:3,1:2}]]);
  assert.deepEqual(validateAnswers(survey,{1:{0:'3',1:2}}),[[1,{0:3,1:2}]]);
  assert.deepEqual(validateAnswers(survey,{1:['3','2']}),[[1,{0:3,1:2}]]);
  survey.questions[0].required=false;
  assert.deepEqual(validateAnswers(survey,{1:{0:3}}),[[1,{0:3}]]);
  assert.deepEqual(validateAnswers(survey,{1:{}}),[[1,null]]);
  assert.equal(validateSurvey({...valid,questions:[{title:'Текст',type:'text'}]}).questions[0].type,'textarea');
});

test('Ten-column matrix persists, aggregates per row and survives copying',async()=>{
  const owner=await register('Матрица','matrix@example.com');
  const rating={labels:['Очень плохо','Плохо','Так себе','Ниже среднего','Средне','Неплохо','Хорошо','Отлично','Прекрасно','Идеально'],rows:['Теория','Практика','Поддержка']};
  const created=await request('/surveys','POST',{...valid,questions:[{title:'Курс',type:'rating',required:false,rating}]},owner);
  assert.equal(created.status,201);const id=created.body.id;
  await request(`/surveys/${id}`,'PATCH',{status:'published'},owner);
  const survey=(await request('/surveys/'+id)).body, qid=survey.questions[0].id;
  assert.deepEqual(survey.questions[0].rating,rating);
  assert.equal((await request(`/surveys/${id}/responses`,'POST',{answers:{[qid]:{0:10,1:3}}})).status,201);
  assert.equal((await request(`/surveys/${id}/responses`,'POST',{answers:{[qid]:{0:10,2:8}}})).status,201);
  assert.equal((await request(`/surveys/${id}/responses`,'POST',{answers:{[qid]:{}}})).status,201);
  const r=(await request(`/surveys/${id}/results`,'GET',undefined,owner)).body;
  assert.equal(r.survey.responseCount,3);assert.equal(r.results[0].answered,2);
  const matrix=r.results[0].matrix;assert.deepEqual(matrix.map(row=>row.answered),[2,1,1]);assert.equal(matrix[0].counts[9].count,2);assert.equal(matrix[1].counts[2].count,1);assert.equal(matrix[2].counts[7].count,1);
  const copy=await request(`/surveys/${id}/copies`,'POST',undefined,owner);
  assert.equal(copy.status,201);assert.equal(copy.body.status,'draft');assert.equal(copy.body.title,survey.title+' (копия)');assert.deepEqual(copy.body.questions[0].rating,rating);
  const stranger=await register('Шаблон','template@example.com');
  const template=await request(`/surveys/${id}/copies`,'POST',undefined,stranger);assert.equal(template.status,201);assert.equal(template.body.responseCount,0);
  assert.equal((await request(`/surveys/${copy.body.id}/copies`,'POST',undefined,stranger)).status,404);
  assert.equal((await request('/surveys/'+id,'DELETE',undefined,owner)).status,204);
});

test('Catalogue paginates in SQL with Link headers and popularity order',async()=>{
  const owner=await register('Каталог','catalog@example.com');
  const ids=[];
  for(let i=0;i<5;i++){const {id}=(await request('/surveys','POST',{...valid,title:'Страница '+i,category:'Развлечения'},owner)).body;await request(`/surveys/${id}`,'PATCH',{status:'published'},owner);ids.push(id);}
  const s=(await request('/surveys/'+ids[1])).body;
  await request(`/surveys/${ids[1]}/responses`,'POST',{answers:{[s.questions[0].id]:s.questions[0].options[0].id,[s.questions[3].id]:3}});
  const first=await request('/surveys?category=entertainment&limit=2');
  assert.equal(first.body.total,5);assert.equal(first.body.pages,3);assert.equal(first.headers.get('x-total-count'),'5');assert.match(first.headers.get('link'),/page=2>; rel="next"/);
  const last=await request('/surveys?category=entertainment&limit=2&page=3');assert.equal(last.body.items.length,1);assert.doesNotMatch(last.headers.get('link'),/rel="next"/);
  assert.equal((await request('/surveys?category=entertainment&sort=popular&limit=1')).body.items[0].id,ids[1]);
  assert.equal((await request('/surveys?category=entertainment&sort=oldest&limit=1')).body.items[0].id,ids[0]);
  assert.equal((await request('/surveys?q='+encodeURIComponent('СТРАНИЦА 3'))).body.items[0].id,ids[3]);
  assert.equal((await request('/surveys?owner=me&status=draft','GET',undefined,owner)).body.total,0);
});

test('OpenAPI document describes every route with security, formats and responses',async()=>{
  const {routes}=await import('../src/api.js');
  const spec=(await request('/openapi.json')).body;
  assert.equal(spec.openapi,'3.1.0');
  for (const route of routes) {
    const label = `${route.method} ${route.path}`;
    const op = spec.paths[route.path.replace(/:(\w+)/g, '{$1}')]?.[route.method.toLowerCase()];
    assert.ok(op, label);
    assert.ok(op.summary && op.responses && op.security && op['x-request-example'], label);
    const [status, response] = Object.entries(op.responses).find(([status]) => Number(status) < 300);
    if (status === '204') assert.equal(response.content, undefined, label);
    else assert.ok((response.content['application/json'] ?? response.content['text/plain']).example !== undefined, label);
    if (op.requestBody) assert.ok(op.requestBody.content['application/json'].example !== undefined, label);
  }
  const refs=JSON.stringify(spec).match(/#\/components\/schemas\/\w+/g);
  for(const ref of new Set(refs))assert.ok(spec.components.schemas[ref.split('/').pop()],ref+' resolves');
});
