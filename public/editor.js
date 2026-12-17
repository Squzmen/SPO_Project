// Survey editor: questions and sections, per-question settings, conditions, duplication and draft autosave.
import { esc, defaultRating, ratingEditor, syncRating, bindRatingEditor } from '/components.js?v=3';

export const TYPES={radio:'Один вариант',checkbox:'Несколько вариантов',select:'Выпадающий список',short:'Короткий ответ',textarea:'Развёрнутый ответ',scale:'Шкала',rating:'Таблица оценок',section:'Раздел (новая страница)'};
const CHOICE=['radio','checkbox','select'];
const FORMATS={text:'Текст',number:'Число',email:'Email',date:'Дата'};
const MODES={anonymous:'Все, без ограничений',browser:'Один ответ с одного браузера',account:'Только вошедшие, один ответ на аккаунт'};
// datetime-local works in local time without a zone; the API stores ISO UTC.
const toLocalInput=iso=>{if(!iso)return '';const d=new Date(iso);return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
const fromLocalInput=v=>v?new Date(v).toISOString():null;
let keySeq=0;
const newKey=()=>'n'+(++keySeq)+Date.now().toString(36);
export const newQuestion=(type='radio')=>({key:newKey(),title:'',hint:'',type,required:type!=='section',options:CHOICE.includes(type)?['','']:[],rating:type==='rating'?defaultRating():null,
  allowOther:false,shuffle:false,minChoices:null,maxChoices:null,format:type==='short'?'text':null,minValue:type==='scale'?0:null,maxValue:type==='scale'?10:null,minLabel:'',maxLabel:'',showIf:null});

export function rulesFields(s){return `<div class="panel" id="rules"><h3>Правила сбора ответов</h3><p class="muted">Участники увидят цель и правила перед вопросами.</p>
  <label class="field"><span>Цель сбора данных</span><textarea name="purpose" maxlength="500" placeholder="Например: улучшить расписание занятий. Результаты нужны только для этого.">${esc(s.purpose||'')}</textarea></label>
  <label class="field"><span>Кто может отвечать</span><select name="responseMode">${Object.entries(MODES).map(([v,l])=>`<option value="${v}" ${v===(s.responseMode||'anonymous')?'selected':''}>${l}</option>`).join('')}</select></label>
  <div class="rules-row"><label class="field"><span>Принимать ответы до</span><input type="datetime-local" name="closesAt" value="${toLocalInput(s.closesAt)}"></label><label class="field"><span>Лимит ответов</span><input type="number" name="maxResponses" min="1" max="100000" placeholder="Без лимита" value="${s.maxResponses??''}"></label></div>
  <p class="muted">Пустые поля — без срока и без лимита. Когда срок истечёт или лимит будет достигнут, опрос перестанет принимать ответы и пропадёт из каталога.</p>
  <label class="field"><span>Сообщение после отправки</span><textarea name="thanksMessage" maxlength="500" placeholder="Например: итоги опубликуем в группе в пятницу.">${esc(s.thanksMessage||'')}</textarea></label>
  <label class="check-label"><input type="checkbox" name="publicResults" ${s.publicResults?'checked':''}>Показывать участникам сводные результаты (без текстовых ответов)</label></div>`;}
export const readRules=root=>({purpose:root.querySelector('[name=purpose]').value,responseMode:root.querySelector('[name=responseMode]').value,closesAt:fromLocalInput(root.querySelector('[name=closesAt]').value),
  maxResponses:root.querySelector('[name=maxResponses]').value||null,thanksMessage:root.querySelector('[name=thanksMessage]').value,publicResults:root.querySelector('[name=publicResults]').checked});

// API questions carry ids; the editor works with stable keys so conditions survive reordering.
function fromApi(s){
  const questions=s.questions.map(q=>({...q,key:'q'+q.id,options:q.options.map(o=>o.label),minLabel:q.minLabel??'',maxLabel:q.maxLabel??''}));
  questions.forEach((q,i)=>{if(!q.showIf)return;const source=s.questions.find(x=>x.id===q.showIf.questionId);q.showIf=source?{key:'q'+source.id,option:source.options.findIndex(o=>o.id===q.showIf.optionId)}:null;});
  return {...s,questions};
}
function toApi(editor){
  const {questions,...meta}=editor;
  return {...meta,questions:questions.map(({key,showIf,...q})=>({...q,showIf:showIf?{question:questions.findIndex(x=>x.key===showIf.key),option:showIf.option}:null}))};
}
// A condition must point to an earlier choice question and an existing option; anything else is dropped.
function fixConditions(editor,toast){
  let dropped=0;
  editor.questions.forEach((q,i)=>{
    if(!q.showIf)return;
    const j=editor.questions.findIndex(x=>x.key===q.showIf.key),source=editor.questions[j];
    if(q.type==='section'||j<0||j>=i||!CHOICE.includes(source.type)||q.showIf.option>=source.options.length){q.showIf=null;dropped++;}
  });
  if(dropped)toast(`Условие показа снято у ${dropped} вопр.: исходный вопрос изменился или стоит ниже.`);
}

const draftKey=editor=>'opros-draft:'+(editor.id||'new');
const storage={get:k=>{try{return JSON.parse(localStorage.getItem(k)||'null');}catch{return null;}},set:(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));}catch{/* storage may be blocked */}},del:k=>{try{localStorage.removeItem(k);}catch{/* ignore */}}};

function questionCard(q,i,editor){
  const number=editor.questions.slice(0,i+1).filter(x=>x.type!=='section').length;
  const head=`<div class="question-head"><span class="question-number">${q.type==='section'?'§':String(number).padStart(2,'0')}</span><select data-type="${i}" aria-label="Тип элемента ${i+1}">${Object.entries(TYPES).map(([v,l])=>`<option value="${v}" ${v===q.type?'selected':''}>${l}</option>`).join('')}</select>
    <button type="button" class="text-button" data-up="${i}" aria-label="Переместить вверх" ${i===0?'disabled':''}>↑</button><button type="button" class="text-button" data-down="${i}" aria-label="Переместить вниз" ${i===editor.questions.length-1?'disabled':''}>↓</button>
    <button type="button" class="text-button" data-duplicate="${i}" aria-label="Дублировать" title="Дублировать">⧉</button><button type="button" class="text-button" data-remove="${i}" aria-label="Удалить">×</button></div>`;
  const title=`<label class="field"><span>${q.type==='section'?'Заголовок раздела':q.type==='rating'?'Название блока оценок':'Вопрос'}</span><input name="question-title" maxlength="500" value="${esc(q.title)}" placeholder="${q.type==='section'?'Например: О вашем опыте':'Введите вопрос'}"></label>
    <label class="field"><span>${q.type==='section'?'Описание раздела':'Пояснение'} (необязательно)</span><input name="hint" maxlength="300" value="${esc(q.hint||'')}" placeholder="${q.type==='section'?'Что участник увидит в начале страницы':'Подсказка мелким шрифтом под вопросом'}"></label>`;
  let body='';
  if(CHOICE.includes(q.type)){
    const mark=q.type==='checkbox'?'□':q.type==='radio'?'○':'▾';
    body=`${q.options.map((o,j)=>`<div class="option-edit"><span class="muted">${mark}</span><input name="option" aria-label="Вариант ${j+1}" maxlength="300" value="${esc(o)}" placeholder="Вариант ${j+1}"><button type="button" class="text-button" data-remove-option="${i}:${j}" aria-label="Удалить вариант">×</button></div>`).join('')}
      <button type="button" class="text-button" data-add-option="${i}">＋ Добавить вариант</button>
      <div class="question-settings"><label class="check-label"><input type="checkbox" name="allow-other" ${q.allowOther?'checked':''}>Вариант «Другое» со своим ответом</label><label class="check-label"><input type="checkbox" name="shuffle" ${q.shuffle?'checked':''}>Перемешивать варианты для каждого участника</label>
      ${q.type==='checkbox'?`<div class="rules-row"><label class="field"><span>Выбрать не меньше</span><input type="number" name="min-choices" min="1" max="31" value="${q.minChoices??''}" placeholder="Без ограничения"></label><label class="field"><span>Выбрать не больше</span><input type="number" name="max-choices" min="1" max="31" value="${q.maxChoices??''}" placeholder="Без ограничения"></label></div>`:''}</div>`;
  }else if(q.type==='short'){
    body=`<div class="question-settings"><label class="field"><span>Формат ответа</span><select name="format" data-format="${i}">${Object.entries(FORMATS).map(([v,l])=>`<option value="${v}" ${v===(q.format||'text')?'selected':''}>${l}</option>`).join('')}</select></label>
      ${q.format==='number'?`<div class="rules-row"><label class="field"><span>Не меньше</span><input type="number" step="any" name="min-value" value="${q.minValue??''}" placeholder="Любое"></label><label class="field"><span>Не больше</span><input type="number" step="any" name="max-value" value="${q.maxValue??''}" placeholder="Любое"></label></div>`:''}
      <p class="notice">${{text:'Одна строка текста до 300 символов.',number:'Участник введёт число; в результатах — среднее, медиана, минимум и максимум.',email:'Проверяется формат адреса. Запрашивайте почту, только если она действительно нужна.',date:'Участник выберет дату в календаре.'}[q.format||'text']}</p></div>`;
  }else if(q.type==='scale'){
    body=`<div class="question-settings"><div class="rules-row"><label class="field"><span>От</span><select name="scale-from">${[0,1].map(v=>`<option value="${v}" ${v===q.minValue?'selected':''}>${v}</option>`).join('')}</select></label><label class="field"><span>До</span><select name="scale-to">${[2,3,4,5,6,7,8,9,10].map(v=>`<option value="${v}" ${v===q.maxValue?'selected':''}>${v}</option>`).join('')}</select></label></div>
      <div class="rules-row"><label class="field"><span>Подпись слева</span><input name="min-label" maxlength="80" value="${esc(q.minLabel||'')}" placeholder="Например: точно нет"></label><label class="field"><span>Подпись справа</span><input name="max-label" maxlength="80" value="${esc(q.maxLabel||'')}" placeholder="Например: точно да"></label></div>
      <p class="notice">Шкала 0–10 с вопросом «Насколько вероятно, что вы порекомендуете…» даёт в результатах индекс NPS.</p></div>`;
  }else if(q.type==='rating')body=ratingEditor(q,i);
  else if(q.type==='section')body='<p class="notice">С этого места начинается новая страница опроса. Участник увидит заголовок и описание раздела и перейдёт к нему кнопкой «Далее».</p>';
  else body='<p class="notice">Участник сможет написать развёрнутый ответ своим текстом.</p>';
  // Conditions may use any earlier choice question; the select lists every "question → option" pair.
  const sources=editor.questions.slice(0,i).map((x,j)=>({x,j})).filter(({x})=>CHOICE.includes(x.type));
  const condition=q.type==='section'||!sources.length?'':`<label class="field condition"><span>Когда показывать</span><select name="show-if" aria-label="Условие показа вопроса ${number}"><option value="">Всегда</option>${sources.flatMap(({x,j})=>x.options.map((o,k)=>`<option value="${x.key}:${k}" ${q.showIf?.key===x.key&&q.showIf.option===k?'selected':''}>Если в ${String(editor.questions.slice(0,j+1).filter(y=>y.type!=='section').length).padStart(2,'0')} «${esc((x.title||'без названия').slice(0,40))}» выбрано «${esc((o||`вариант ${k+1}`).slice(0,40))}»</option>`)).join('')}</select></label>`;
  const foot=q.type==='section'?'':`<div class="question-foot"><label class="check-label"><input name="required" type="checkbox" ${q.required?'checked':''}>${q.type==='rating'?'Обязательный ответ в каждой строке':'Обязательный вопрос'}</label></div>`;
  return `<section class="panel question-card ${q.type==='section'?'section-card':''}" data-question="${i}">${head}${title}${body}${condition}${foot}</section>`;
}

function sync(editor){
  const root=document.querySelector('#editor');if(!root)return;
  editor.title=root.querySelector('#title').value;editor.description=root.querySelector('#description').value;editor.category=root.querySelector('#category').value;
  Object.assign(editor,readRules(root.querySelector('#rules')));
  root.querySelectorAll('[data-question]').forEach(el=>{
    const q=editor.questions[Number(el.dataset.question)],val=name=>el.querySelector(`[name=${name}]`),num=name=>val(name)?.value===''?null:Number(val(name)?.value);
    q.title=val('question-title').value;q.hint=val('hint').value;q.required=!!val('required')?.checked;
    if(CHOICE.includes(q.type)){q.options=[...el.querySelectorAll('[name=option]')].map(i=>i.value);q.allowOther=val('allow-other').checked;q.shuffle=val('shuffle').checked;}
    if(q.type==='checkbox'){q.minChoices=num('min-choices');q.maxChoices=num('max-choices');}
    if(q.type==='short'){q.format=val('format').value;if(q.format==='number'){q.minValue=num('min-value');q.maxValue=num('max-value');}}
    if(q.type==='scale'){q.minValue=Number(val('scale-from').value);q.maxValue=Number(val('scale-to').value);q.minLabel=val('min-label').value;q.maxLabel=val('max-label').value;}
    const cond=val('show-if')?.value;q.showIf=cond?{key:cond.split(':')[0],option:Number(cond.split(':')[1])}:null;
    syncRating(q,el);
  });
}

export async function editPage({app,api,toast,user,categories,categoryOptions,version,current,setDirty},id){
  if(!user){location.hash='#/login';return;}
  let editor;
  if(id){
    const s=await api('/surveys/'+id);if(version!==current())return;
    if(s.owner_id!==user.id)throw Object.assign(new Error('Редактировать опрос может только автор.'),{status:403});
    if(s.responseCount){lockedEditor({app,api,toast,categoryOptions},s);return;}
    editor=fromApi(s);
  }else editor={title:'',description:'',category:categories[0],purpose:'',responseMode:'anonymous',closesAt:null,maxResponses:null,thanksMessage:'',publicResults:false,questions:[newQuestion()]};
  const saved=storage.get(draftKey(editor));
  let draftOffer=saved&&(!id||saved.editor.id===editor.id)?saved:null;
  let timer;
  const autosave=()=>{clearTimeout(timer);timer=setTimeout(()=>{sync(editor);storage.set(draftKey(editor),{savedAt:Date.now(),editor});},600);};
  const draw=()=>{
    app.innerHTML=`<div class="narrow" id="editor"><a class="back" href="#/mine">← Мои опросы</a><h1 class="page-title">${editor.id?'Редактирование опроса':'Новый опрос'}</h1><p class="muted">Хороший вопрос — начало интересного разговора.</p>
      ${draftOffer?`<div class="notice draft-offer" role="status">Найден несохранённый черновик от ${new Date(draftOffer.savedAt).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'})}. <span class="actions"><button type="button" class="secondary" id="draft-restore">Восстановить</button><button type="button" class="text-button" id="draft-discard">Удалить черновик</button></span></div>`:''}
      <div class="panel"><label class="field"><span>Название опроса</span><input id="title" maxlength="160" value="${esc(editor.title)}" placeholder="Что вы хотите узнать?"></label><label class="field"><span>Описание</span><textarea id="description" maxlength="2000" placeholder="Расскажите, о чём этот опрос и для кого он">${esc(editor.description)}</textarea></label><label class="field"><span>Категория</span><select id="category">${categoryOptions(editor.category)}</select></label></div>
      ${rulesFields(editor)}
      <div class="section-head"><h2>Вопросы</h2><span class="muted">${editor.questions.length} / 50</span></div>
      ${editor.questions.map((q,i)=>questionCard(q,i,editor)).join('')}
      <div class="add-row"><button type="button" class="wide-button" id="add-question">＋ Добавить вопрос</button><button type="button" class="secondary" id="add-section">＋ Раздел (новая страница)</button></div>
      <div class="editor-actions"><a href="#/mine" class="button secondary">Отмена</a><div class="actions"><button class="secondary" id="save">Сохранить</button><button id="publish">${editor.status==='published'?'Сохранить и открыть':'Опубликовать'}</button></div></div>
      <p class="muted">Черновик сохраняется в этом браузере автоматически. Сохранённые опросы-черновики видны только вам; опубликованный опрос появится в каталоге.</p></div>`;
    bind();
  };
  const change=fn=>{sync(editor);fn();fixConditions(editor,toast);setDirty(true);draw();autosave();};
  function bind(){
    const root=document.querySelector('#editor');
    root.oninput=()=>{setDirty(true);autosave();};root.onchange=e=>{if(!e.target.matches('[data-type],[data-format],[name=scale-from],[name=scale-to],[name=show-if]'))autosave();};
    bindRatingEditor(editor,change,toast);
    document.querySelector('#draft-restore')?.addEventListener('click',()=>{editor=draftOffer.editor;draftOffer=null;setDirty(true);fixConditions(editor,toast);draw();toast('Черновик восстановлен');});
    document.querySelector('#draft-discard')?.addEventListener('click',()=>{storage.del(draftKey(editor));draftOffer=null;draw();});
    const add=type=>{if(editor.questions.length>=50)return toast('Не больше 50 вопросов и разделов');change(()=>editor.questions.push(newQuestion(type)));};
    document.querySelector('#add-question').onclick=()=>add('radio');document.querySelector('#add-section').onclick=()=>add('section');
    root.querySelectorAll('[data-type]').forEach(el=>el.onchange=()=>change(()=>{
      const q=editor.questions[+el.dataset.type],fresh=newQuestion(el.value);
      // Shared fields survive a type change; type-specific settings start from defaults.
      Object.assign(q,{type:el.value,required:el.value!=='section'&&q.required,format:fresh.format,minValue:fresh.minValue,maxValue:fresh.maxValue,minChoices:null,maxChoices:null});
      if(CHOICE.includes(q.type)&&q.options.length<2)q.options=['',''];
      if(!CHOICE.includes(q.type)){q.options=[];q.allowOther=false;q.shuffle=false;}
      if(q.type==='rating')q.rating??=defaultRating();
      if(q.type==='section')q.showIf=null;
    }));
    root.querySelectorAll('[data-format],[name=scale-from],[name=scale-to],[name=show-if]').forEach(el=>el.onchange=()=>change(()=>{}));
    root.querySelectorAll('[data-remove]').forEach(el=>el.onclick=()=>{if(editor.questions.length===1)return toast('Оставьте хотя бы один вопрос');change(()=>editor.questions.splice(+el.dataset.remove,1));});
    root.querySelectorAll('[data-up],[data-down]').forEach(el=>el.onclick=()=>change(()=>{const i=+(el.dataset.up??el.dataset.down),j=i+(el.dataset.up!==undefined?-1:1);[editor.questions[i],editor.questions[j]]=[editor.questions[j],editor.questions[i]];}));
    root.querySelectorAll('[data-duplicate]').forEach(el=>el.onclick=()=>{
      if(editor.questions.length>=50)return toast('Не больше 50 вопросов и разделов');
      change(()=>{
        const i=+el.dataset.duplicate,original=editor.questions[i],copy={...structuredClone(original),key:newKey()};delete copy.id;
        editor.questions.splice(i+1,0,copy);
        const dependents=editor.questions.filter(q=>q.showIf?.key===original.key&&q!==copy).length;
        toast(dependents?`Вопрос продублирован. Условия ${dependents} вопр., ссылающихся на оригинал, на копию не переносятся.`:'Вопрос продублирован');
        setTimeout(()=>document.querySelector(`[data-question="${i+1}"] [name=question-title]`)?.focus(),0);
      });
    });
    root.querySelectorAll('[data-add-option]').forEach(el=>el.onclick=()=>{if(editor.questions[+el.dataset.addOption].options.length>=30)return toast('Не больше 30 вариантов');change(()=>editor.questions[+el.dataset.addOption].options.push(''));});
    root.querySelectorAll('[data-remove-option]').forEach(el=>el.onclick=()=>{
      const [i,j]=el.dataset.removeOption.split(':').map(Number),q=editor.questions[i];
      if(q.options.length<=2)return toast('Нужно хотя бы два варианта');
      change(()=>{q.options.splice(j,1);editor.questions.forEach(x=>{if(x.showIf?.key!==q.key)return;if(x.showIf.option===j)x.showIf=null;else if(x.showIf.option>j)x.showIf.option--;});});
    });
    document.querySelector('#save').onclick=()=>save(false);document.querySelector('#publish').onclick=()=>save(true);
  }
  async function save(publish){
    sync(editor);document.querySelectorAll('.editor-actions button').forEach(b=>b.disabled=true);
    try{
      const result=await api(editor.id?'/surveys/'+editor.id:'/surveys',editor.id?'PUT':'POST',toApi(editor));
      storage.del(draftKey(editor));editor.id=result.id;storage.del(draftKey(editor));
      if(publish)await api(`/surveys/${result.id}`,'PATCH',{status:'published'});
      setDirty(false);toast(publish?'Опрос опубликован':'Опрос сохранён');location.hash=publish?'#/survey/'+result.id:'#/mine';
    }catch(e){toast(e.message);}
    finally{document.querySelectorAll('.editor-actions button').forEach(b=>b.disabled=false);}
  }
  draw();
}

// After the first response only metadata stays editable; questions are locked to keep results valid.
export function lockedEditor({app,api,toast,categoryOptions},s){
  app.innerHTML=`<div class="narrow" id="editor"><a class="back" href="#/mine">← Мои опросы</a><h1 class="page-title">Редактирование опроса</h1><p class="notice">У опроса уже есть ответы (${s.responseCount}), поэтому вопросы заблокированы — так результаты остаются достоверными. Название, описание, категорию и правила сбора менять можно. Чтобы изменить вопросы, создайте копию.</p>${s.hiddenReason?`<p class="notice">Опрос скрыт модератором: «${esc(s.hiddenReason)}». Участники его не видят.</p>`:''}<form id="meta-form"><div class="panel"><label class="field"><span>Название опроса</span><input name="title" maxlength="160" required value="${esc(s.title)}"></label><label class="field"><span>Описание</span><textarea name="description" maxlength="2000">${esc(s.description)}</textarea></label><label class="field"><span>Категория</span><select name="category">${categoryOptions(s.category)}</select></label></div>${rulesFields(s)}<div class="actions"><button type="submit">Сохранить</button><button type="button" class="secondary" id="copy-locked">Создать копию с вопросами</button><a class="button secondary" href="#/results/${s.id}">Результаты</a></div></form></div>`;
  document.querySelector('#meta-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('[type=submit]');b.disabled=true;try{const f=new FormData(e.target);await api('/surveys/'+s.id,'PATCH',{title:f.get('title'),description:f.get('description'),category:f.get('category'),...readRules(e.target)});toast('Изменения сохранены');location.hash='#/mine';}catch(err){toast(err.message);}finally{b.disabled=false;}};
  document.querySelector('#copy-locked').onclick=async()=>{try{const copy=await api(`/surveys/${s.id}/copies`,'POST');location.hash='#/edit/'+copy.id;}catch(e){toast(e.message);}};
}
