// Taking a survey: pages by sections, conditional questions, progress, saved drafts, inline errors and a review step.
import { esc, dateTime, matrixQuestion } from '/components.js?v=3';
import { formatAnswer, resultBlocks } from '/results-view.js?v=2';

const CHOICE=['radio','checkbox','select'];
const HINTS={radio:'Один вариант',checkbox:'Несколько вариантов',select:'Выберите из списка',textarea:'Развёрнутый ответ',scale:'Шкала',rating:'Таблица оценок',short:'Короткий ответ'};
const FORMAT_HINTS={number:'Число',email:'Email',date:'Дата'};
const MODE_NOTES={anonymous:'Ответы анонимны: имя и аккаунт к анкете не привязываются.',browser:'Один ответ с браузера: браузер запомнит случайный код, чтобы не принять повторную анкету. Код не связан с вашими ответами.',account:'Отвечать могут только вошедшие пользователи, по одному разу. Автор не видит, кто ответил: отметка об участии хранится отдельно от анкеты.'};
export const canAnswer=s=>s.acceptingResponses&&!s.viewer?.answered&&!s.viewer?.needsLogin;
const choicesOf=v=>v==null?[]:typeof v==='number'?[v]:Array.isArray(v)?v:v.choices;
const shuffle=list=>{const a=[...list];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
const storage={get:k=>{try{return JSON.parse(localStorage.getItem(k)||'null');}catch{return null;}},set:(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));}catch{/* storage may be blocked */}},del:k=>{try{localStorage.removeItem(k);}catch{/* ignore */}}};

function surveyNotices(s){
  const closed={draft:'Предпросмотр черновика. Опубликуйте опрос в личном кабинете, чтобы принимать ответы.',closed:'Опрос закрыт автором и больше не принимает ответы.',deadline:'Срок приёма ответов истёк.',limit:'Лимит ответов исчерпан — опрос больше не принимает анкеты.',hidden:`Опрос скрыт модератором${s.hiddenReason?`: «${esc(s.hiddenReason)}»`:''}. Участники его не видят.`};
  const limits=[s.closesAt&&s.acceptingResponses?`Приём ответов до ${dateTime(s.closesAt)}`:'',s.maxResponses&&s.acceptingResponses?`осталось мест: ${s.maxResponses-s.responseCount}`:''].filter(Boolean).join(' · ');
  const summary=s.publicResults&&s.status!=='draft'?` <a href="#/summary/${s.id}">Посмотреть итоги →</a>`:'';
  return `${s.closedReason?`<p class="notice">${closed[s.closedReason]}${s.closedReason!=='draft'&&s.closedReason!=='hidden'?summary:''}</p>`:''}${s.viewer?.answered?`<p class="notice">Вы уже ответили на этот опрос. Спасибо!${summary}</p>`:''}${s.viewer?.needsLogin&&s.acceptingResponses?'<p class="notice">Автор принимает ответы только от вошедших пользователей, по одному на аккаунт. <a href="#/login">Войдите</a> или <a href="#/register">создайте аккаунт</a>, чтобы ответить.</p>':''}
  <section class="panel privacy-note"><h3>О сборе данных</h3><ul><li>Автор: ${esc(s.author)}. Цель: ${s.purpose?esc(s.purpose):'автор не указал цель сбора.'}</li><li>Ответы видит только автор опроса${s.publicResults?'; участникам открыты сводные цифры без текстовых ответов':''}.</li><li>${MODE_NOTES[s.responseMode]||MODE_NOTES.anonymous}</li><li>Не указывайте лишние персональные данные — ФИО, телефон, адрес, — если автор не объяснил, зачем они нужны.</li></ul>${limits?`<p class="muted">${limits}</p>`:''}</section>`;
}

const otherInput=q=>`<input class="other-input" name="q${q.id}-other" maxlength="500" placeholder="Ваш вариант" aria-label="Свой вариант: ${esc(q.title)}" disabled>`;
function inputs(q){
  const name='q'+q.id,clear=`<button type="button" class="text-button" data-clear="${name}">Сбросить выбор</button>`;
  if(CHOICE.includes(q.type)){
    const options=q.shuffle?shuffle(q.options):q.options;
    if(q.type==='select')return `<select name="${name}" aria-label="${esc(q.title)}"><option value="">Выберите вариант…</option>${options.map(o=>`<option value="${o.id}">${esc(o.label)}</option>`).join('')}${q.allowOther?'<option value="other">Другое (свой вариант)…</option>':''}</select>${q.allowOther?otherInput(q):''}`;
    const type=q.type==='checkbox'?'checkbox':'radio';
    return options.map(o=>`<label class="answer-option"><input type="${type}" name="${name}" value="${o.id}">${esc(o.label)}</label>`).join('')
      +(q.allowOther?`<label class="answer-option other-option"><input type="${type}" name="${name}" value="other">Другое:</label>${otherInput(q)}`:'')+(!q.required&&type==='radio'?clear:'');
  }
  if(q.type==='rating')return matrixQuestion(q);
  if(q.type==='scale'){
    const range=Array.from({length:q.maxValue-q.minValue+1},(_,k)=>q.minValue+k);
    return `<div class="scale-choice" role="radiogroup" aria-label="${esc(q.title)}">${range.map(v=>`<label><input type="radio" name="${name}" value="${v}" aria-label="${v}${v===q.minValue&&q.minLabel?' — '+esc(q.minLabel):''}${v===q.maxValue&&q.maxLabel?' — '+esc(q.maxLabel):''}"><span>${v}</span></label>`).join('')}</div>${q.minLabel||q.maxLabel?`<div class="scale-ends"><span>${esc(q.minLabel??'')}</span><span>${esc(q.maxLabel??'')}</span></div>`:''}${!q.required?clear:''}`;
  }
  if(q.type==='short'){
    const attrs={text:'type="text" maxlength="300"',number:'type="text" inputmode="decimal"',email:'type="email" maxlength="254" autocomplete="email"',date:'type="date"'}[q.format||'text'];
    const placeholder={text:'Ваш ответ…',number:q.minValue!=null&&q.maxValue!=null?`Число от ${q.minValue} до ${q.maxValue}`:'Число',email:'name@example.com',date:''}[q.format||'text'];
    return `<input class="short-input" name="${name}" ${attrs} aria-label="${esc(q.title)}" placeholder="${esc(placeholder)}">`;
  }
  return `<textarea name="${name}" maxlength="5000" aria-label="${esc(q.title)}" placeholder="Ваш ответ…"></textarea>`;
}
function limitsHint(q){
  if(q.type!=='checkbox'||(!q.minChoices&&!q.maxChoices))return '';
  return q.minChoices&&q.maxChoices?(q.minChoices===q.maxChoices?` · Выберите ровно ${q.minChoices}`:` · Выберите от ${q.minChoices} до ${q.maxChoices}`):q.minChoices?` · Выберите не меньше ${q.minChoices}`:` · Выберите не больше ${q.maxChoices}`;
}

function readValue(q,data){
  const name='q'+q.id;
  if(CHOICE.includes(q.type)){
    const values=data.getAll(name).filter(v=>v!==''),ids=values.filter(v=>v!=='other').map(Number);
    if(values.includes('other'))return {choices:ids,other:(data.get(name+'-other')||'').trim()};
    if(!ids.length)return null;
    return q.type==='checkbox'?ids:ids[0];
  }
  if(q.type==='rating'){const o={};q.rating.rows.forEach((_,i)=>{const v=data.get(`${name}r${i}`);if(v!==null)o[i]=Number(v);});return Object.keys(o).length?o:null;}
  if(q.type==='scale'){const v=data.get(name);return v===null||v===''?null:Number(v);}
  const v=data.get(name)||'';return v.trim()?v.trim():null;
}
// Mirrors the server rules so mistakes are shown next to the question before sending.
function check(q,v){
  if(v===null)return q.required?(q.type==='rating'?'Оцените каждую строку.':'Ответьте на этот вопрос.'):null;
  if(CHOICE.includes(q.type)){
    if(v.other!==undefined&&!v.other)return 'Напишите свой вариант или снимите отметку «Другое».';
    const n=choicesOf(v).length+(v.other?1:0);
    if(q.type==='checkbox'&&q.minChoices&&n<q.minChoices)return `Выберите не меньше ${q.minChoices} вар.`;
    if(q.type==='checkbox'&&q.maxChoices&&n>q.maxChoices)return `Выберите не больше ${q.maxChoices} вар.`;
  }
  if(q.type==='rating'&&q.required&&Object.keys(v).length<q.rating.rows.length)return 'Оцените каждую строку.';
  if(q.type==='short'&&q.format==='number'){
    if(!/^-?\d+([.,]\d+)?$/.test(v))return 'Введите число, например 12 или 3,5.';
    const n=Number(v.replace(',','.'));
    if(q.minValue!=null&&n<q.minValue)return `Число должно быть не меньше ${q.minValue}.`;
    if(q.maxValue!=null&&n>q.maxValue)return `Число должно быть не больше ${q.maxValue}.`;
  }
  if(q.type==='short'&&q.format==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))return 'Введите адрес в формате name@example.com.';
  if(q.type==='short'&&q.format==='date'&&!/^\d{4}-\d{2}-\d{2}$/.test(v))return 'Выберите дату.';
  return null;
}

export async function surveyPage({app,api,toast,user,trackError},id,version,current){
  const s=await api('/surveys/'+id);if(version!==current())return;
  const owner=user?.id===s.owner_id,answerable=canAnswer(s),draftKey='opros-answers:'+s.id;
  // Sections start new pages; a page with no section before it is the first page.
  const pages=[[]];s.questions.forEach(q=>{if(q.type==='section'&&pages.at(-1).length)pages.push([]);pages.at(-1).push(q);});
  const pageOf=new Map(pages.flatMap((p,i)=>p.map(q=>[q.id,i])));
  const questions=s.questions.filter(q=>q.type!=='section');
  const number=new Map(questions.map((q,i)=>[q.id,i+1]));
  let page=0;
  const block=q=>q.type==='section'
    ?`<section class="panel section-block" data-item="${q.id}"><div class="eyebrow">Раздел ${pageOf.get(q.id)+1} из ${pages.length}</div><h2>${esc(q.title)}</h2>${q.hint?`<p class="survey-description">${esc(q.hint)}</p>`:''}</section>`
    :`<section class="panel question-block" data-item="${q.id}"><div class="question-title"><span class="q-num">${number.get(q.id)}</span>. ${esc(q.title)} ${q.required?'<span class="required">*</span>':''}</div>${q.hint?`<p class="question-help">${esc(q.hint)}</p>`:''}<p class="question-hint">${HINTS[q.type]}${q.type==='short'&&FORMAT_HINTS[q.format]?' · '+FORMAT_HINTS[q.format]:''}${limitsHint(q)}${q.required?'':' · Можно пропустить'}</p>${inputs(q)}<p class="field-error" role="alert" hidden></p></section>`;
  app.innerHTML=`<div class="narrow survey-take"><a class="back" href="#/all">← Все опросы</a><div class="panel"><span class="badge">${esc(s.category)}</span><h1 class="page-title">${esc(s.title)}</h1><p class="survey-description">${esc(s.description)}</p><p class="muted">${esc(s.author)} · ${questions.length} вопр. · ~${Math.max(1,Math.ceil(questions.length*.5))} мин.${pages.length>1?` · ${pages.length} стр.`:''}</p>${owner?`<div class="actions"><button class="secondary" id="share">Скопировать ссылку</button><a class="button secondary" href="#/results/${id}">Результаты</a><a class="button secondary" href="#/edit/${id}">Редактор</a></div>`:user?`<div class="actions"><button class="secondary" id="template" type="button">Использовать как шаблон</button></div>`:''}</div>
    ${surveyNotices(s)}<div id="draft-note"></div>
    ${answerable||s.status==='draft'?`<div class="survey-progress" aria-live="polite"><p class="muted" id="progress-text"></p><progress id="progress-bar" max="1" value="0"></progress></div>`:''}
    <form id="response-form" novalidate>${s.questions.map(block).join('')}<div id="response-error" role="alert"></div><div class="step-nav"><button type="button" class="secondary" id="prev">← Назад</button><span class="muted" id="step-label"></span><button type="button" id="next">Далее →</button>${answerable?'<button type="submit" id="to-review">Проверить ответы →</button>':''}</div></form>
    <div id="review"></div></div>`;
  const form=document.querySelector('#response-form');

  function evaluate(){
    const data=new FormData(form),values=new Map(),visible=new Set();
    for(const q of s.questions){
      if(q.type==='section'){visible.add(q.id);continue;}
      if(q.showIf&&!(visible.has(q.showIf.questionId)&&choicesOf(values.get(q.showIf.questionId)).includes(q.showIf.optionId)))continue;
      visible.add(q.id);values.set(q.id,readValue(q,data));
    }
    return {values,visible};
  }
  function render(){
    const {values,visible}=evaluate();
    form.querySelectorAll('[data-item]').forEach(el=>{const qid=+el.dataset.item;el.hidden=pageOf.get(qid)!==page||!visible.has(qid);});
    form.querySelectorAll('.other-input').forEach(input=>{
      const qid=+input.name.slice(1,-6),field=form.querySelector(`[name=q${qid}]`);
      const on=field?.tagName==='SELECT'?field.value==='other':!!form.querySelector(`[name=q${qid}][value=other]:checked`);
      input.disabled=!on;input.hidden=!on;
    });
    const shown=questions.filter(q=>visible.has(q.id)),done=shown.filter(q=>values.get(q.id)!==null).length;
    // Numbers follow the questions the respondent actually sees, so a hidden condition leaves no gap.
    shown.forEach((q,i)=>{number.set(q.id,i+1);const el=form.querySelector(`[data-item="${q.id}"] .q-num`);if(el)el.textContent=i+1;});
    const text=document.querySelector('#progress-text'),bar=document.querySelector('#progress-bar');
    if(text){text.textContent=`${pages.length>1?`Шаг ${page+1} из ${pages.length} · `:''}Отвечено ${done} из ${shown.length}`;bar.max=Math.max(shown.length,1);bar.value=done;}
    document.querySelector('#prev').hidden=page===0;
    document.querySelector('#next').hidden=page===pages.length-1;
    document.querySelector('#step-label').textContent=pages.length>1?`Страница ${page+1} из ${pages.length}`:'';
    const submit=document.querySelector('#to-review');if(submit)submit.hidden=page!==pages.length-1;
    document.querySelector('.step-nav').hidden=pages.length===1&&!answerable;
  }
  const showError=(qid,message)=>{const el=form.querySelector(`[data-item="${qid}"]`),p=el?.querySelector('.field-error');if(!p)return;p.textContent=message||'';p.hidden=!message;el.classList.toggle('has-error',!!message);};
  // Validates visible questions on the given pages; shows errors and focuses the first problem.
  function validate(pageNumbers){
    const {values,visible}=evaluate();let first=null;
    for(const q of questions){
      if(!pageNumbers.includes(pageOf.get(q.id)))continue;
      const message=visible.has(q.id)?check(q,values.get(q.id)):null;showError(q.id,message);
      if(message&&!first)first=q;
    }
    if(first){trackError();page=pageOf.get(first.id);render();const el=form.querySelector(`[data-item="${first.id}"]`);el.scrollIntoView({behavior:'smooth',block:'center'});el.querySelector('input:not([disabled]),textarea,select,button')?.focus({preventScroll:true});}
    return !first;
  }
  const saveDraft=()=>{if(!answerable)return;storage.set(draftKey,{page,fields:[...new FormData(form)]});};
  function restoreDraft(){
    const draft=storage.get(draftKey);if(!answerable||!draft?.fields?.length)return;
    // Choices first, so the "other" inputs are enabled before their text is put back.
    for(const pass of [0,1])for(const [name,value] of draft.fields){
      if(name.endsWith('-other')!==!!pass)continue;
      const fields=[...form.querySelectorAll(`[name="${CSS.escape(name)}"]`)];
      for(const f of fields){if(['radio','checkbox'].includes(f.type)){if(f.value===value)f.checked=true;}else{f.value=value;if(f.tagName==='SELECT')f.dispatchEvent(new Event('change',{bubbles:true}));}}
      if(!pass)render();
    }
    page=Math.min(draft.page||0,pages.length-1);render();
    document.querySelector('#draft-note').innerHTML='<p class="notice">Восстановили незаконченные ответы из этого браузера. <button type="button" class="text-button" id="clear-draft">Начать заново</button></p>';
    document.querySelector('#clear-draft').onclick=()=>{storage.del(draftKey);form.reset();form.querySelectorAll('select').forEach(sel=>sel.dispatchEvent(new Event('change',{bubbles:true})));page=0;document.querySelector('#draft-note').innerHTML='';render();};
  }
  form.addEventListener('input',e=>{render();const qid=+e.target.closest('[data-item]')?.dataset.item;if(qid&&form.querySelector(`[data-item="${qid}"]`)?.classList.contains('has-error'))validate([pageOf.get(qid)]);saveDraft();});
  form.addEventListener('change',()=>{render();saveDraft();});
  form.querySelectorAll('[data-clear]').forEach(b=>b.onclick=()=>{form.querySelectorAll(`[name=${b.dataset.clear}]`).forEach(i=>i.checked=false);render();saveDraft();});
  document.querySelector('#prev').onclick=()=>{page--;render();saveDraft();form.scrollIntoView({behavior:'smooth'});};
  document.querySelector('#next').onclick=()=>{if(answerable&&!validate([page]))return;page++;render();saveDraft();form.scrollIntoView({behavior:'smooth'});};
  document.querySelector('#share')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(location.href);toast('Ссылка скопирована');}catch{toast('Скопируйте ссылку из адресной строки');}});
  document.querySelector('#template')?.addEventListener('click',async()=>{try{const copy=await api(`/surveys/${id}/copies`,'POST');toast('Копия создана в «Моих опросах»');location.hash='#/edit/'+copy.id;}catch(e){toast(e.message);}});

  form.onsubmit=e=>{e.preventDefault();if(!answerable||!validate(pages.map((_,i)=>i)))return;showReview();};
  function showReview(){
    const {values,visible}=evaluate(),box=document.querySelector('#review');
    form.hidden=true;document.querySelector('.survey-progress')?.setAttribute('hidden','');
    box.innerHTML=`<section class="panel review"><div class="eyebrow">Последний шаг</div><h2>Проверьте ответы</h2><p class="muted">Ответы ещё не отправлены. Исправить можно любой из них.</p><dl class="response-answers">${questions.filter(q=>visible.has(q.id)).map(q=>`<dt>${number.get(q.id)}. ${esc(q.title)}</dt><dd>${esc(formatAnswer(q,values.get(q.id)))} <button type="button" class="text-button" data-edit="${q.id}">Изменить</button></dd>`).join('')}</dl><div id="send-error" role="alert"></div><div class="actions"><button type="button" class="secondary" id="review-back">← К вопросам</button><button type="button" id="send">Отправить ответы →</button></div></section>`;
    box.scrollIntoView({behavior:'smooth'});
    const back=qid=>{box.innerHTML='';form.hidden=false;document.querySelector('.survey-progress')?.removeAttribute('hidden');if(qid){page=pageOf.get(qid);render();form.querySelector(`[data-item="${qid}"]`)?.scrollIntoView({behavior:'smooth',block:'center'});}else render();};
    document.querySelector('#review-back').onclick=()=>back(null);
    box.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>back(+b.dataset.edit));
    document.querySelector('#send').onclick=async e=>{
      e.target.disabled=true;
      const answers={};for(const [qid,v] of values)if(v!==null)answers[qid]=v;
      try{await api(`/surveys/${id}/responses`,'POST',{answers});}
      catch(err){
        e.target.disabled=false;
        // The server names the question it rejected; take the respondent straight to it.
        if(err.questionId&&pageOf.has(err.questionId)){back(err.questionId);showError(err.questionId,err.message);return;}
        document.querySelector('#send-error').innerHTML=`<p class="error">${esc(err.message)}</p>`;return;
      }
      storage.del(draftKey);
      app.innerHTML=`<div class="success-stage"><section class="narrow panel success"><div class="eyebrow">Мнение принято / спасибо</div><div class="success-icon" aria-hidden="true">✓</div><h1>Спасибо за ваше мнение!</h1><p class="survey-description">${s.thanksMessage?esc(s.thanksMessage):'Ответы сохранены и помогут автору узнать больше.'}</p><div class="actions success-actions">${s.publicResults?`<a class="button secondary" href="#/summary/${id}">Посмотреть итоги</a>`:''}<a class="button" href="#/">Найти другой опрос →</a></div><div class="success-stamp" aria-hidden="true">ОПРОСНИК / ПРИЁМ ЗАВЕРШЁН</div></section></div>`;
      window.scrollTo(0,0);
    };
  }
  render();restoreDraft();
}

export async function summaryPage({app,api},id,version,current){
  const {survey:s,results}=await api(`/surveys/${id}/summary`);if(version!==current())return;
  app.innerHTML=`<div class="narrow"><a class="back" href="#/survey/${id}">← К опросу</a><h1 class="page-title">Итоги опроса</h1><p class="survey-description">${esc(s.title)}</p><div class="panel"><div class="stat">${s.responseCount}</div><p class="muted">Всего ответов. Автор открыл сводные цифры; текстовые ответы видит только он.</p></div>${resultBlocks(results,s.responseCount,{texts:false})}</div>`;
}
