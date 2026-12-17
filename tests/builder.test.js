import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const temp=mkdtempSync(join(tmpdir(),'oprosnik-builder-'));
process.env.DB_PATH=join(temp,'test.db');process.env.NODE_ENV='test';process.env.RATE_LIMIT_AUTH='1000';process.env.RATE_LIMIT_RESPONSES='1000';
const {server}=await import('../server.js');
let base,cookie;
before(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;cookie=(await request('/users','POST',{name:'Конструктор',email:'builder@example.com',password:'test-password-123'})).cookie;});
after(async()=>{await new Promise(resolve=>server.close(resolve));try{rmSync(temp,{recursive:true,force:true});}catch{/* Windows keeps SQLite open until exit. */}});
async function request(path,method='GET',data,auth,extra={}){
  const r=await fetch(base+'/api/v1'+path,{method,headers:{...(method!=='GET'?{'Content-Type':'application/json'}:{}),...(auth?{Cookie:auth}:{}),...extra},body:data===undefined?undefined:JSON.stringify(data)});
  const text=await r.text();let body=text;try{body=JSON.parse(text);}catch{/* CSV or empty */}
  return {status:r.status,body,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
// Index 0 is a page section; question 3 is shown only to those who picked "Да" in question 1.
const full={title:'Все возможности',category:'other',thanksMessage:'Итоги опубликуем в пятницу.',questions:[
  {type:'section',title:'О вас',hint:'Пара вопросов для начала'},
  {type:'radio',title:'Пользуетесь порталом?',hint:'Учитывайте только этот семестр',required:true,options:['Да','Нет'],allowOther:true,shuffle:true},
  {type:'checkbox',title:'Что нравится?',options:['Скорость','Дизайн','Поиск'],minChoices:2,maxChoices:2},
  {type:'textarea',title:'Почему пользуетесь?',required:true,showIf:{question:1,option:0}},
  {type:'select',title:'Курс',required:true,options:['1','2','3','4']},
  {type:'short',title:'Возраст',format:'number',minValue:14,maxValue:99},
  {type:'short',title:'Почта для связи',format:'email'},
  {type:'short',title:'Дата последнего входа',format:'date'},
  {type:'scale',title:'Порекомендуете друзьям?',required:true,minLabel:'Нет',maxLabel:'Точно да'},
]};
const ids=s=>Object.fromEntries(s.questions.map((q,i)=>[i,q]));

test('Builder: every item type, hints, choices settings and conditions are stored and returned',async()=>{
  const created=await request('/surveys','POST',full,cookie);assert.equal(created.status,201);
  const s=created.body,q=ids(s);
  assert.equal(s.thanksMessage,'Итоги опубликуем в пятницу.');assert.equal(s.publicResults,false);
  assert.deepEqual(s.questions.map(x=>x.type),['section','radio','checkbox','textarea','select','short','short','short','scale']);
  assert.equal(q[0].required,false);assert.equal(q[1].hint,'Учитывайте только этот семестр');assert.equal(q[1].allowOther,true);assert.equal(q[1].shuffle,true);
  assert.equal(q[2].minChoices,2);assert.equal(q[2].maxChoices,2);
  assert.deepEqual(q[3].showIf,{questionId:q[1].id,optionId:q[1].options[0].id});
  assert.equal(q[5].format,'number');assert.equal(q[5].minValue,14);
  assert.deepEqual([q[8].minValue,q[8].maxValue,q[8].minLabel,q[8].maxLabel],[0,10,'Нет','Точно да']);
  const list=(await request('/surveys?owner=me','GET',undefined,cookie)).body;assert.equal(list.items[0].questionCount,8,'sections are not counted as questions');
  // A GET representation can be sent back as is: conditions are remapped by id.
  const again=await request('/surveys/'+s.id,'PUT',s,cookie);assert.equal(again.status,200);
  const r=ids(again.body);assert.deepEqual(r[3].showIf,{questionId:r[1].id,optionId:r[1].options[0].id});
  const copy=(await request(`/surveys/${s.id}/copies`,'POST',undefined,cookie)).body,c=ids(copy);
  assert.deepEqual(c[3].showIf,{questionId:c[1].id,optionId:c[1].options[0].id});assert.notEqual(c[1].id,r[1].id);
  await request('/surveys/'+copy.id,'DELETE',undefined,cookie);await request('/surveys/'+s.id,'DELETE',undefined,cookie);
});

test('Builder: invalid settings are rejected',async()=>{
  const bad=async(patch,index=1)=>(await request('/surveys','POST',{...full,questions:full.questions.map((q,i)=>i===index?{...q,...patch}:q)},cookie)).status;
  assert.equal(await bad({showIf:{question:5,option:0}},3),400,'condition must point backwards');
  assert.equal(await bad({showIf:{question:1,option:7}},3),400);
  assert.equal(await bad({showIf:{question:1,option:0}},0),400,'sections cannot be conditional');
  assert.equal(await bad({showIf:{question:3,option:0}},4),400,'source must be a choice question');
  assert.equal(await bad({minChoices:3,maxChoices:2},2),400);
  assert.equal(await bad({maxChoices:5},2),400);
  assert.equal(await bad({maxValue:11},8),400);
  assert.equal(await bad({minValue:2},8),400);
  assert.equal(await bad({format:'phone'},5),400);
  assert.equal(await bad({minValue:50,maxValue:10},5),400);
  assert.equal((await request('/surveys','POST',{...full,questions:[{type:'section',title:'Только раздел'}]},cookie)).status,400);
});

test('Answers: other variant, choice limits, formats, scale and conditional visibility',async()=>{
  const {id}=(await request('/surveys','POST',{...full,publicResults:false},cookie)).body;
  await request('/surveys/'+id,'PATCH',{status:'published'},cookie);
  const s=(await request('/surveys/'+id)).body,q=ids(s);
  const yes=q[1].options[0].id,no=q[1].options[1].id;
  const valid={[q[1].id]:yes,[q[2].id]:[q[2].options[0].id,q[2].options[1].id],[q[3].id]:'Удобно',[q[4].id]:q[4].options[1].id,[q[5].id]:'20,5',[q[6].id]:'me@example.com',[q[7].id]:'2026-10-01',[q[8].id]:10};
  const send=answers=>request(`/surveys/${id}/responses`,'POST',{answers});
  const problem=async(patch,questionIndex)=>{const r=await send({...valid,...patch});assert.equal(r.status,400,JSON.stringify(patch));assert.equal(r.body.questionId,q[questionIndex].id);};
  await problem({[q[2].id]:[q[2].options[0].id]},2);
  await problem({[q[2].id]:q[2].options.map(o=>o.id)},2);
  await problem({[q[4].id]:{choices:[],other:'Пятый'}},4);
  await problem({[q[5].id]:'5'},5);
  await problem({[q[5].id]:'много'},5);
  await problem({[q[6].id]:'не почта'},6);
  await problem({[q[7].id]:'2026-02-30'},7);
  await problem({[q[8].id]:11},8);
  await problem({[q[1].id]:{choices:[yes],other:'И то и другое'}},1);
  await problem({[q[3].id]:''},3);
  assert.equal((await send(valid)).status,201);
  // With "Нет" the conditional question is hidden: it may be skipped and a stray answer is discarded.
  assert.equal((await send({...valid,[q[1].id]:no,[q[3].id]:undefined,[q[8].id]:3})).status,201);
  assert.equal((await send({...valid,[q[1].id]:no,[q[3].id]:'Лишний ответ',[q[8].id]:0})).status,201);
  assert.equal((await send({...valid,[q[1].id]:{choices:[],other:'Иногда'},[q[3].id]:undefined,[q[8].id]:9})).status,201);
  const form=await fetch(`${base}/api/v1/surveys/${id}/responses`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:`answers[${q[1].id}][other]=${encodeURIComponent('Через форму')}&answers[${q[2].id}][]=${q[2].options[1].id}&answers[${q[2].id}][]=${q[2].options[2].id}&answers[${q[4].id}]=${q[4].options[0].id}&answers[${q[8].id}]=7`});
  assert.equal(form.status,201);

  const rr=await request(`/surveys/${id}/results`,'GET',undefined,cookie);assert.equal(rr.status,200,JSON.stringify(rr.body));const r=rr.body.results,res=ids({questions:r});
  assert.equal(res[1].counts.find(c=>c.id===yes).count,1);assert.equal(res[1].other.count,2);assert.deepEqual(res[1].other.texts,['Через форму','Иногда']);
  assert.equal(res[3].shown,1);assert.equal(res[3].answered,1);assert.deepEqual(res[3].texts,['Удобно']);
  assert.equal(res[5].stats.avg,20.5);assert.equal(res[8].stats.count,5);
  assert.deepEqual(res[8].distribution.filter(d=>d.count).map(d=>[d.value,d.count]),[[0,1],[3,1],[7,1],[9,1],[10,1]]);
  assert.equal(res[8].nps,0,'promoters 9 and 10, detractors 0 and 3, passive 7: (2−2)/5');
  const list=(await request(`/surveys/${id}/responses?limit=10`,'GET',undefined,cookie)).body.items;
  assert.deepEqual(list[0].answers[q[1].id],{choices:[],other:'Через форму'});
  assert.equal(list.at(-1).answers[q[5].id],20.5);assert.equal(list.at(-3).answers[q[3].id],undefined,'the answer to a hidden question was not stored');
  const csv=(await request(`/surveys/${id}/responses?format=csv`,'GET',undefined,cookie)).body;
  assert.match(csv,/Другое: Через форму/);assert.doesNotMatch(csv.split('\r\n')[0],/О вас/,'sections have no column');
  assert.match((await request(`/surveys/${id}/results?format=csv`,'GET',undefined,cookie)).body,/"NPS"/);
});

test('Public summary: only when the author opens it, and never with free-text answers',async()=>{
  const {id}=(await request('/surveys','POST',full,cookie)).body;
  await request('/surveys/'+id,'PATCH',{status:'published'},cookie);
  const s=(await request('/surveys/'+id)).body,q=ids(s);
  await request(`/surveys/${id}/responses`,'POST',{answers:{[q[1].id]:{choices:[],other:'Секрет'},[q[4].id]:q[4].options[0].id,[q[8].id]:8,[q[7].id]:'2026-01-02'}});
  assert.equal((await request(`/surveys/${id}/summary`)).status,403);
  assert.equal((await request(`/surveys/${id}/summary`,'GET',undefined,cookie)).status,200,'the author can always preview it');
  assert.equal((await request('/surveys/'+id,'PATCH',{publicResults:true},cookie)).body.publicResults,true);
  const summary=(await request(`/surveys/${id}/summary`)).body;
  assert.equal(summary.survey.responseCount,1);assert.equal(summary.results.some(r=>r.type==='section'),false);
  const radio=summary.results.find(r=>r.id===q[1].id),date=summary.results.find(r=>r.id===q[7].id);
  assert.equal(radio.other.count,1);assert.deepEqual(radio.other.texts,[]);assert.deepEqual(date.texts,[]);
  assert.equal(JSON.stringify(summary).includes('Секрет'),false);
});
