export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const dateTime=iso=>new Date(iso).toLocaleString('ru-RU',{dateStyle:'long',timeStyle:'short'});
export const defaultRating=()=>({labels:['1','2','3','4','5'],rows:['']});
export function ratingEditor(q,i){
  q.rating??=defaultRating();
  return `<div class="matrix-settings">
    <div class="matrix-setting-head"><div><h3>Шкала оценок</h3><p class="muted">Цифры или слова — подпишите каждый столбец.</p></div>
    <label class="field scale-count"><span>Количество оценок</span><select data-scale="${i}" aria-label="Количество оценок">${Array.from({length:9},(_,n)=>n+2).map(n=>`<option value="${n}" ${q.rating.labels.length===n?'selected':''}>${n}</option>`).join('')}</select></label></div>
    <div class="scale-labels">${q.rating.labels.map((v,j)=>`<label class="field"><span>Столбец ${j+1}</span><input name="rating-label" aria-label="Подпись оценки ${j+1}" maxlength="80" value="${esc(v)}"></label>`).join('')}</div>
    <div class="matrix-setting-head"><div><h3>Строки таблицы</h3><p class="muted">Каждая строка — отдельный вопрос с общей шкалой.</p></div><span class="muted">${q.rating.rows.length} / 20</span></div>
    ${q.rating.rows.map((v,j)=>`<div class="option-edit"><span class="row-index">${String(j+1).padStart(2,'0')}</span><input name="rating-row" aria-label="Строка таблицы ${j+1}" maxlength="300" value="${esc(v)}" placeholder="Например, насколько понятен материал?"><button type="button" class="text-button" data-remove-row="${i}:${j}" aria-label="Удалить строку ${j+1}" ${q.rating.rows.length===1?'disabled':''}>×</button></div>`).join('')}
    <button type="button" class="text-button" data-add-row="${i}">＋ Добавить строку-вопрос</button>
    <p class="notice">Участник выбирает одну оценку в каждой строке. Если блок обязательный, нужно ответить во всех строках.</p>
  </div>`;
}
export function syncRating(q,el){
  if(q.type==='rating')q.rating={labels:[...el.querySelectorAll('[name=rating-label]')].map(i=>i.value),rows:[...el.querySelectorAll('[name=rating-row]')].map(i=>i.value)};
}
export function bindRatingEditor(editor,change,toast){
  document.querySelectorAll('[data-scale]').forEach(el=>el.onchange=()=>change(()=>{
    const labels=editor.questions[+el.dataset.scale].rating.labels,count=+el.value;
    editor.questions[+el.dataset.scale].rating.labels=Array.from({length:count},(_,j)=>labels[j]??String(j+1));
  }));
  document.querySelectorAll('[data-add-row]').forEach(el=>el.onclick=()=>{
    if(editor.questions[+el.dataset.addRow].rating.rows.length>=20)return toast('Не больше 20 строк в таблице');
    change(()=>editor.questions[+el.dataset.addRow].rating.rows.push(''));
  });
  document.querySelectorAll('[data-remove-row]').forEach(el=>el.onclick=()=>change(()=>{
    const [i,j]=el.dataset.removeRow.split(':').map(Number);
    if(editor.questions[i].rating.rows.length>1)editor.questions[i].rating.rows.splice(j,1);
  }));
}
export function matrixQuestion(q){
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="Таблица оценок: ${esc(q.title)}"><table class="rating-table"><caption class="sr-only">${esc(q.title)} — одна оценка в каждой строке</caption><thead><tr><th scope="col">Вопрос</th>${q.rating.labels.map(label=>`<th scope="col">${esc(label)}</th>`).join('')}${!q.required?'<th scope="col"><span class="sr-only">Сбросить</span></th>':''}</tr></thead><tbody>${q.rating.rows.map((row,i)=>`<tr><th scope="row">${esc(row)}</th>${q.rating.labels.map((label,j)=>`<td data-label="${esc(label)}"><label class="matrix-choice"><input type="radio" name="q${q.id}r${i}" value="${j+1}" aria-label="${esc(row)}: ${esc(label)}"></label></td>`).join('')}${!q.required?`<td><button type="button" class="text-button" data-clear="q${q.id}r${i}" aria-label="Сбросить оценку: ${esc(row)}">×</button></td>`:''}</tr>`).join('')}</tbody></table></div><p class="question-hint table-hint">Одна оценка в строке. Если таблица не помещается, прокрутите её вправо →</p>`;
}
export function matrixResults(q){
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="Результаты таблицы: ${esc(q.title)}"><table class="rating-table result-table"><caption class="sr-only">Распределение оценок по строкам</caption><thead><tr><th scope="col">Вопрос</th>${q.rating.labels.map(l=>`<th scope="col">${esc(l)}</th>`).join('')}<th scope="col">Ответили</th></tr></thead><tbody>${q.matrix.map(row=>`<tr><th scope="row">${esc(row.label)}</th>${row.counts.map(c=>`<td class="${c.count?'has-votes':''}"><strong>${c.count}</strong><span>${row.answered?Math.round(c.count/row.answered*100):0}%</span></td>`).join('')}<td>${row.answered}</td></tr>`).join('')}</tbody></table></div><p class="question-hint">Проценты рассчитаны от числа ответивших на каждую строку.</p>`;
}
// Native selects retain form values; styled comboboxes keep both popup and field consistent.
export function installSelects(app){
  let selectId=0;
  function enhance(){
    app.querySelectorAll('select:not([data-enhanced])').forEach(select=>{
      select.dataset.enhanced='true';
      const wrap=document.createElement('div');wrap.className='custom-select';
      const label=select.getAttribute('aria-label')||select.closest('label')?.querySelector('span')?.textContent||'Выберите вариант';
      select.before(wrap);wrap.append(select);select.hidden=true;select.tabIndex=-1;select.setAttribute('aria-hidden','true');
      const button=document.createElement('button');button.type='button';button.className='select-trigger';button.setAttribute('role','combobox');button.setAttribute('aria-label',label);button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');
      const list=document.createElement('div');list.className='select-menu';list.id='select-menu-'+(++selectId);list.role='listbox';list.hidden=true;list.setAttribute('aria-label',label);button.setAttribute('aria-controls',list.id);
      wrap.append(button,list);
      let active=select.selectedIndex;
      const paint=()=>{
        button.textContent=select.selectedOptions[0]?.textContent||'Выберите';
        list.innerHTML=[...select.options].map((o,i)=>`<div role="option" class="select-option ${i===active?'highlighted':''}" id="${list.id}-${i}" data-index="${i}" aria-selected="${i===select.selectedIndex}">${esc(o.textContent)}<span aria-hidden="true">${i===select.selectedIndex?'✓':''}</span></div>`).join('');
        if(!list.hidden)button.setAttribute('aria-activedescendant',list.id+'-'+active);
      };
      const close=()=>{list.hidden=true;button.setAttribute('aria-expanded','false');button.removeAttribute('aria-activedescendant');wrap.classList.remove('open');};
      wrap.closeSelect=close;
      const open=()=>{
        document.querySelectorAll('.custom-select.open').forEach(other=>other.closeSelect?.());
        active=select.selectedIndex;list.hidden=false;wrap.classList.add('open');
        wrap.classList.toggle('opens-up',button.getBoundingClientRect().bottom>innerHeight-280&&button.getBoundingClientRect().top>280);
        button.setAttribute('aria-expanded','true');paint();list.children[active]?.scrollIntoView({block:'nearest'});
      };
      const choose=index=>{select.selectedIndex=index;active=index;close();paint();select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));};
      button.onclick=()=>list.hidden?open():close();
      // Keep focus on the combobox until click selects an option. Otherwise
      // focusout hides the popup between mousedown and click.
      list.addEventListener('mousedown',e=>e.preventDefault());
      list.onclick=e=>{const o=e.target.closest('[data-index]');if(o){choose(+o.dataset.index);if(button.isConnected)button.focus();}};
      button.onkeydown=e=>{
        if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
          e.preventDefault();if(list.hidden)open();
          active=e.key==='Home'?0:e.key==='End'?select.options.length-1:Math.min(select.options.length-1,Math.max(0,active+(e.key==='ArrowDown'?1:-1)));
          paint();list.children[active]?.scrollIntoView({block:'nearest'});
        }else if(e.key==='Enter'||e.key===' '){e.preventDefault();if(list.hidden)open();else choose(active);}
        else if(e.key==='Escape'){e.preventDefault();close();}
        else if(e.key==='Tab')close();
        else if(e.key.length===1){const index=[...select.options].findIndex(o=>o.textContent.toLocaleLowerCase('ru').startsWith(e.key.toLocaleLowerCase('ru')));if(index>=0){if(list.hidden)open();active=index;paint();list.children[active]?.scrollIntoView({block:'nearest'});}}
      };
      wrap.addEventListener('focusout',e=>{if(!wrap.contains(e.relatedTarget))close();});
      select.addEventListener('change',()=>{active=select.selectedIndex;paint();});paint();
    });
  }
  document.addEventListener('click',e=>document.querySelectorAll('.custom-select.open').forEach(w=>{if(!w.contains(e.target))w.closeSelect?.();}));
  new MutationObserver(enhance).observe(app,{childList:true,subtree:true});enhance();
}
