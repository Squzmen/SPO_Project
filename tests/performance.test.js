import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import http from 'node:http';
const temp=mkdtempSync(join(tmpdir(),'oprosnik-perf-'));
process.env.DB_PATH=join(temp,'test.db');process.env.NODE_ENV='test';process.env.RATE_LIMIT_AUTH='1000';process.env.RATE_LIMIT_RESPONSES='1000';
const {server}=await import('../server.js');
const {db}=await import('../src/store.js');
let base,port,cookie;
before(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;base=`http://127.0.0.1:${port}`;cookie=(await request('/users','POST',{name:'Замеры',email:'perf@example.com',password:'test-password-123'})).cookie;});
after(async()=>{await new Promise(resolve=>server.close(resolve));try{rmSync(temp,{recursive:true,force:true});}catch{/* Windows keeps SQLite open until exit. */}});
async function request(path,method='GET',data,auth){
  const r=await fetch(base+'/api/v1'+path,{method,headers:{...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(auth?{Cookie:auth}:{})},body:data===undefined?undefined:JSON.stringify(data)});
  const text=await r.text();let body=text;try{body=JSON.parse(text);}catch{/* empty */}
  return {status:r.status,body,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
// fetch() decompresses on its own; the raw client shows what actually crosses the network.
const raw=(path,headers={})=>new Promise((ok,bad)=>http.get({host:'127.0.0.1',port,path,headers},res=>{const c=[];res.on('data',d=>c.push(d));res.on('end',()=>ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(c)}));}).on('error',bad));

test('Static files: compressed once, cached for a year when versioned, revalidated with ETag',async()=>{
  const plain=await raw('/app.js?v=1'),br=await raw('/app.js?v=1',{'accept-encoding':'gzip, deflate, br'}),gz=await raw('/app.js?v=1',{'accept-encoding':'gzip'});
  assert.equal(plain.headers['content-encoding'],undefined);
  assert.equal(br.headers['content-encoding'],'br');assert.equal(gz.headers['content-encoding'],'gzip');
  assert.deepEqual(brotliDecompressSync(br.body),plain.body);assert.deepEqual(gunzipSync(gz.body),plain.body);
  assert.ok(br.body.length<plain.body.length/3,'JavaScript shrinks at least threefold');
  assert.equal(br.headers.vary,'Accept-Encoding');
  assert.match(br.headers['cache-control'],/max-age=31536000, immutable/);
  assert.equal((await raw('/')).headers['cache-control'],'no-cache','the page itself is always revalidated');
  assert.equal((await raw('/fonts/Tiny5-Regular.ttf')).headers['cache-control'],'public, max-age=300','unversioned files are cached briefly');
  assert.notEqual(br.headers.etag,plain.headers.etag,'each encoding is its own representation');
  const again=await raw('/app.js?v=1',{'accept-encoding':'br','if-none-match':br.headers.etag});
  assert.equal(again.status,304);assert.equal(again.body.length,0);
  assert.match((await raw('/')).headers['content-security-policy'],/img-src 'self' data: blob:/,'transition pictures are blob: images');
});

test('Database runs in WAL mode with relaxed fsync',()=>{
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  assert.equal(db.prepare('PRAGMA synchronous').get().synchronous,1,'NORMAL');
});

test('Results: numeric statistics from SQL histograms and a cache that follows every questionnaire',async()=>{
  const created=await request('/surveys','POST',{title:'Кэш результатов',category:'other',questions:[
    {type:'scale',title:'Оценка',required:true},{type:'short',title:'Часы',format:'number'},{type:'textarea',title:'Комментарий'}]},cookie);
  const id=created.body.id;assert.equal((await request(`/surveys/${id}`,'PATCH',{status:'published'},cookie)).status,200);
  const [scale,hours,text]=(await request(`/surveys/${id}`)).body.questions;
  const answer=(s,h,t)=>request(`/surveys/${id}/responses`,'POST',{answers:{[scale.id]:s,[hours.id]:h,[text.id]:t}});
  const results=async()=>Object.fromEntries((await request(`/surveys/${id}/results`,'GET',undefined,cookie)).body.results.map(q=>[q.id,q]));
  for(const [s,h,t] of [[10,4,'А'],[9,1,''],[2,7,'Б']])assert.equal((await answer(s,h,t)).status,201);
  let r=await results();
  assert.deepEqual(r[hours.id].stats,{count:3,avg:4,min:1,max:7,median:4});
  assert.deepEqual(r[hours.id].texts,['7','1','4'],'numbers are listed newest first');
  assert.equal(r[scale.id].nps,33);assert.equal(r[scale.id].distribution.find(d=>d.value===9).count,1);
  assert.deepEqual(r[text.id].texts,['Б','А']);
  // A new questionnaire must be visible at once although the previous results were cached.
  assert.equal((await answer(3,5,'В')).status,201);
  r=await results();
  assert.equal(r[scale.id].answered,4);assert.deepEqual(r[hours.id].stats,{count:4,avg:4.25,min:1,max:7,median:4.5});
  assert.equal(r[scale.id].nps,0);assert.deepEqual(r[text.id].texts,['В','Б','А']);
  // Deleting the newest and adding another gives the same count and even the same id (SQLite reuses rowids).
  const newest=(await request(`/surveys/${id}/responses`,'GET',undefined,cookie)).body.items[0].id;
  assert.equal((await request(`/surveys/${id}/responses/${newest}`,'DELETE',undefined,cookie)).status,204);
  assert.equal((await answer(10,10,'Г')).status,201);
  r=await results();
  assert.equal(r[scale.id].answered,4);assert.deepEqual(r[text.id].texts,['Г','Б','А']);assert.equal(r[hours.id].stats.max,10);
});

test('Catalogue cache: a page is reused until anything is written, then rebuilt at once',async()=>{
  const {listSurveys}=await import('../src/surveys.js'),{dataVersion}=await import('../src/store.js');
  const created=await request('/surveys','POST',{title:'Кэш каталога',category:'other',questions:[{type:'radio',title:'Да?',required:true,options:['Да','Нет']}]},cookie);
  const id=created.body.id,find=async()=>(await request('/surveys?limit=100')).body.items.find(s=>s.id===id);
  assert.equal(await find(),undefined,'a draft is not in the catalogue');
  assert.equal((await request(`/surveys/${id}`,'PATCH',{status:'published'},cookie)).status,200);
  assert.equal((await find()).responseCount,0,'publishing shows the survey without waiting for the cache to expire');
  // Read-only requests leave the version alone, so the same object (and its stored body) is served again.
  const version=dataVersion(),first=listSurveys({limit:100});
  assert.strictEqual(listSurveys({limit:100}),first);assert.equal(dataVersion(),version);
  const question=(await request(`/surveys/${id}`)).body.questions[0];
  assert.equal((await request(`/surveys/${id}/responses`,'POST',{answers:{[question.id]:question.options[0].id}})).status,201);
  assert.notEqual(dataVersion(),version);assert.notStrictEqual(listSurveys({limit:100}),first);
  assert.equal((await find()).responseCount,1,'a new answer is counted on the card at once');
  // The owner's own list is never cached.
  assert.notStrictEqual(listSurveys({ownerId:1,limit:100}),listSurveys({ownerId:1,limit:100}));
});

test('Results cache cannot reuse another survey’s results when SQLite reuses its ID', async () => {
  const create = async title => {
    const response = await request('/surveys', 'POST', { title, category: 'other', publicResults: true,
      questions: [{ type: 'radio', title, options: ['Да', 'Нет'], required: true }] }, cookie);
    assert.equal(response.status, 201);
    const { id, questions: [question] } = response.body;
    assert.equal((await request(`/surveys/${id}`, 'PATCH', { status: 'published' }, cookie)).status, 200);
    assert.equal((await request(`/surveys/${id}/responses`, 'POST', { answers: { [question.id]: question.options[0].id } })).status, 201);
    db.prepare("UPDATE surveys SET updated='2026-11-25 10:00:00' WHERE id=?").run(id);
    return id;
  };
  const old = await create('Первый вопрос');
  assert.equal((await request(`/surveys/${old}/summary`)).body.results[0].title, 'Первый вопрос');
  assert.equal((await request(`/surveys/${old}`, 'DELETE', undefined, cookie)).status, 204);
  const replacement = await create('Новый вопрос');
  assert.equal(replacement, old);
  assert.equal((await request(`/surveys/${replacement}/summary`)).body.results[0].title, 'Новый вопрос');
});

test('Stored response bodies: built once, compressed in the background, revalidated by any ETag',async()=>{
  const created=await request('/surveys','POST',{title:'Готовые ответы',category:'other',questions:[{type:'textarea',title:'Отзыв',required:true}]},cookie);
  const id=created.body.id;assert.equal((await request(`/surveys/${id}`,'PATCH',{status:'published'},cookie)).status,200);
  const question=(await request(`/surveys/${id}`)).body.questions[0],answer=text=>request(`/surveys/${id}/responses`,'POST',{answers:{[question.id]:text}});
  for(let i=0;i<40;i++)assert.equal((await answer(`Отзыв ${i}: `+'очень подробный текст ответа '.repeat(12))).status,201);
  const path=`/api/v1/surveys/${id}/results`,auth={cookie},wait=ms=>new Promise(r=>setTimeout(r,ms));
  const plain=await raw(path,auth);
  assert.equal(plain.status,200);assert.ok(plain.body.length>8*1024,'large enough to be compressed');assert.equal(plain.headers['content-encoding'],undefined);
  assert.match(plain.headers.vary,/Accept-Encoding/);
  // Compression runs on the thread pool after the first request; until it is ready the plain body is served.
  let br;for(let i=0;i<50&&!(br=await raw(path,{...auth,'accept-encoding':'br'})).headers['content-encoding'];i++)await wait(20);
  assert.equal(br.headers['content-encoding'],'br');assert.deepEqual(brotliDecompressSync(br.body),plain.body);
  assert.ok(br.body.length<plain.body.length/4);
  let gz;for(let i=0;i<50&&!(gz=await raw(path,{...auth,'accept-encoding':'gzip'})).headers['content-encoding'];i++)await wait(20);
  assert.equal(gz.headers['content-encoding'],'gzip');assert.deepEqual(gunzipSync(gz.body),plain.body);
  assert.notEqual(br.headers.etag,plain.headers.etag);
  for(const tag of [plain.headers.etag,br.headers.etag,gz.headers.etag])assert.equal((await raw(path,{...auth,'accept-encoding':'br','if-none-match':tag})).status,304);
  const csv=await raw(path+'?format=csv',auth);
  assert.match(csv.headers['content-disposition'],/results\.csv/);assert.equal((await raw(path+'?format=csv',auth)).body.equals(csv.body),true);
  // New data: the stored body must not survive it, whatever the encoding.
  assert.equal((await answer('Самый свежий отзыв')).status,201);
  const fresh=await raw(path,{...auth,'accept-encoding':'br'}),body=JSON.parse((fresh.headers['content-encoding']?brotliDecompressSync(fresh.body):fresh.body).toString());
  assert.equal(body.results[0].texts[0],'Самый свежий отзыв');assert.equal(body.survey.responseCount,41);
  assert.equal((await raw(path,{...auth,'if-none-match':plain.headers.etag})).status,200,'an old ETag no longer matches');
  // Renaming the survey changes the response although the cached results are the same object.
  assert.equal((await request(`/surveys/${id}`,'PATCH',{title:'Готовые ответы: новое имя'},cookie)).status,200);
  assert.equal(JSON.parse((await raw(path,auth)).body.toString()).survey.title,'Готовые ответы: новое имя');
  assert.equal((await raw(path,{})).status,401,'stored bodies never bypass the access check');
});

test('API token: "last used" is written once a minute, not on every request',async()=>{
  const token=(await request('/users/me/tokens','POST',{name:'Редкая запись',scopes:['surveys:read'],days:1},cookie)).body;
  const call=()=>fetch(base+'/api/v1/surveys?owner=me',{headers:{Authorization:'Bearer '+token.token}});
  const used=()=>db.prepare('SELECT last_used FROM api_tokens WHERE id=?').get(token.id).last_used;
  assert.equal(used(),null);assert.equal((await call()).status,200);
  const first=used();assert.ok(first>0);
  await new Promise(r=>setTimeout(r,15));assert.equal((await call()).status,200);
  assert.equal(used(),first,'a second request within the minute writes nothing');
  db.prepare('UPDATE api_tokens SET last_used=? WHERE id=?').run(first-61_000,token.id);
  assert.equal((await call()).status,200);assert.ok(used()>=first,'after a minute the time is refreshed');
});

test('WAL checkpoints: the automatic one is only a safety net, the worker thread can be switched off',async()=>{
  assert.equal(db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint,8000);
  // Writes go on working whatever the worker does; closeDatabase() stops it before the last connection closes.
  const {run,closeDatabase}=await import('../src/store.js');
  assert.equal(run('UPDATE users SET failed_logins=failed_logins WHERE id=1').changes,1);
  assert.equal(typeof closeDatabase,'function');
});
