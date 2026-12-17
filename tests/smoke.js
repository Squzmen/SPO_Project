// Post-deployment check of the REST API: node tests/smoke.js (BASE_URL defaults to http://127.0.0.1:3000).
// Read-only by default. SMOKE_WRITE=1 also walks the full write cycle with a throwaway account
// that is deleted at the end, so production data stays untouched.
const base=(process.env.BASE_URL||'http://127.0.0.1:3000').replace(/\/$/,''), api=base+'/api/v1';
const results=[];let cookie='';
async function check(name,fn){const t=Date.now();try{const note=await fn();results.push({check:name,ok:true,ms:Date.now()-t,note:note??''});}catch(e){results.push({check:name,ok:false,ms:Date.now()-t,note:e.message});}}
const expect=(cond,msg)=>{if(!cond)throw new Error(msg);};
async function call(path,{method='GET',body,headers={},raw=false}={}){
  const r=await fetch(api+path,{method,headers:{...(body!==undefined||method!=='GET'?{'Content-Type':'application/json',Origin:base}:{}),...(cookie?{Cookie:cookie}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const setCookie=r.headers.get('set-cookie');if(setCookie)cookie=setCookie.split(';')[0];
  const text=await r.text();return {status:r.status,headers:r.headers,text,json:!raw&&text?(()=>{try{return JSON.parse(text);}catch{return null;}})():null};
}

await check('GET /health → 200, БД доступна',async()=>{const r=await call('/health');expect(r.status===200&&r.json.checks.database==='ok','status '+r.status);return `v${r.json.version}, схема ${r.json.schemaVersion}, uptime ${r.json.uptime} с`;});
await check('Главная страница и заголовки безопасности',async()=>{const r=await fetch(base+'/');expect(r.status===200,'status '+r.status);for(const h of ['content-security-policy','x-content-type-options','x-frame-options'])expect(r.headers.get(h),'нет '+h);return base.startsWith('https')?`HSTS: ${r.headers.get('strict-transport-security')??'нет'}`:'HTTP (HSTS не проверялся)';});
await check('GET /openapi.json',async()=>{const r=await call('/openapi.json');expect(r.json?.openapi==='3.1.0','нет спецификации');return Object.keys(r.json.paths).length+' путей';});
await check('GET /categories (JSON, XML, CSV)',async()=>{const j=await call('/categories');const x=await call('/categories',{headers:{Accept:'application/xml'},raw:true});const c=await call('/categories?format=csv',{raw:true});expect(j.json.total>0&&x.text.startsWith('<?xml')&&c.headers.get('content-type').startsWith('text/csv'),'форматы');return j.json.total+' категорий';});
let sample;
await check('GET /surveys с пагинацией',async()=>{const r=await call('/surveys?limit=5');expect(r.status===200&&r.headers.get('x-total-count')!==null&&r.headers.get('link'),'нет заголовков пагинации');sample=r.json.items[0];return `опубликовано ${r.json.total}`;});
if(sample)await check('GET /surveys/{id} и 304 по ETag',async()=>{const r=await call('/surveys/'+sample.id);const again=await call('/surveys/'+sample.id,{headers:{'If-None-Match':r.headers.get('etag')}});expect(r.status===200&&again.status===304,`${r.status}/${again.status}`);return `опрос ${sample.id}`;});
await check('Ошибки: 404 problem+json, 405, 410, 401',async()=>{
  const a=await call('/surveys/999999999'),b=await call('/categories',{method:'DELETE'}),c=await fetch(base+'/api/surveys'),d=await call('/surveys?owner=me');
  expect(a.status===404&&a.headers.get('content-type').startsWith('application/problem+json')&&b.status===405&&c.status===410&&d.status===401,`${a.status} ${b.status} ${c.status} ${d.status}`);});
await check('Чужой Origin блокируется',async()=>{const r=await call('/session',{method:'POST',body:{},headers:{Origin:'https://evil.example'}});expect(r.status===403,'status '+r.status);});

if(process.env.SMOKE_WRITE==='1'){
  const email=`smoke-${Date.now()}@example.invalid`,password='smoke-check-'+Math.random().toString(36).slice(2);let id,token;
  await check('POST /users (временный аккаунт)',async()=>{const r=await call('/users',{method:'POST',body:{name:'Smoke test',email,password}});expect(r.status===201&&cookie,'status '+r.status);});
  await check('POST /surveys → PATCH published',async()=>{const r=await call('/surveys',{method:'POST',body:{title:'Smoke',category:'other',questions:[{title:'Работает?',type:'radio',required:true,options:['Да','Нет']}]}});expect(r.status===201,'status '+r.status);id=r.json.id;const p=await call('/surveys/'+id,{method:'PATCH',body:{status:'published'}});expect(p.status===200,'patch '+p.status);});
  await check('POST /surveys/{id}/responses (анонимно)',async()=>{const s=(await call('/surveys/'+id)).json;const saved=cookie;cookie='';const r=await call(`/surveys/${id}/responses`,{method:'POST',body:{answers:{[s.questions[0].id]:s.questions[0].options[0].id}}});cookie=saved;expect(r.status===201,'status '+r.status);});
  await check('Токен API: выпуск и чтение результатов',async()=>{const t=await call('/users/me/tokens',{method:'POST',body:{name:'smoke',scopes:['results:read'],days:1}});token=t.json.token;const saved=cookie;cookie='';const r=await call(`/surveys/${id}/results`,{headers:{Authorization:'Bearer '+token}});cookie=saved;expect(r.status===200&&r.json.results[0].counts[0].count===1,'status '+r.status);});
  await check('DELETE /users/me (очистка)',async()=>{const r=await call('/users/me',{method:'DELETE',body:{password}});expect(r.status===204,'status '+r.status);const after=await call(`/surveys/${id}`);expect(after.status===404,'опрос остался');});
}

console.table(results.map(r=>({...r,ok:r.ok?'✔':'✖'})));
const failed=results.filter(r=>!r.ok).length;
console.log(failed?`Провалено проверок: ${failed} из ${results.length}`:`Все ${results.length} проверок пройдены: ${base}`);
process.exitCode=failed?1:0;
