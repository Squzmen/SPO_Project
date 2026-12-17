// Developer documentation rendered from /api/v1/openapi.json, so it always matches the server.
const ACCESS={public:'Без входа','user':'Вход или любой токен','session':'Только браузерная сессия',admin:'Администратор (браузерная сессия)'};
const FORMAT={json:'JSON',xml:'XML',csv:'CSV'};

export async function apiDocsPage({app,api,esc,version,current}){
  const spec=await api('/openapi.json');
  if(version!==current())return;
  const resolve=s=>s?.$ref?spec.components.schemas[s.$ref.split('/').pop()]:s;
  const example=media=>{
    const json=media?.['application/json'];
    const value=json?.example??resolve(json?.schema)?.example;
    return value===undefined?(media?.['text/plain']?.example??''):JSON.stringify(value,null,2);
  };
  const fields=schema=>{const s=resolve(schema);return s?.properties?Object.entries(s.properties).map(([k,v])=>`<code>${esc(k)}</code>${(s.required||[]).includes(k)?'<span class="required">*</span>':''}`).join(', '):'';};
  const operations=Object.entries(spec.paths).flatMap(([path,methods])=>Object.entries(methods).map(([method,op])=>({path,method:method.toUpperCase(),...op})));
  const tags=spec.tags.map(t=>t.name);
  const endpoint=op=>`<details class="panel endpoint" id="op-${op.operationId}"><summary><span class="method method-${op.method.toLowerCase()}">${op.method}</span><code class="endpoint-path">${esc(op.path)}</code><span class="endpoint-summary">${esc(op.summary)}</span></summary>
    <div class="endpoint-body">${op.description?`<p>${esc(op.description)}</p>`:''}
      <p class="muted">Доступ: <strong>${esc(ACCESS[op['x-auth']]||'право '+op['x-auth'])}</strong>${op['x-formats'].length?` · Ответ: ${op['x-formats'].map(f=>FORMAT[f]).join(', ')}`:''}</p>
      ${op.parameters?.length?`<div class="table-scroll" tabindex="0" role="region" aria-label="Параметры"><table class="rating-table param-table"><thead><tr><th scope="col">Параметр</th><th scope="col">Где</th><th scope="col">Описание</th></tr></thead><tbody>${op.parameters.map(p=>`<tr><th scope="row"><code>${esc(p.name)}</code>${p.required?'<span class="required">*</span>':''}</th><td>${{path:'путь',query:'строка запроса',header:'заголовок'}[p.in]}</td><td>${esc(p.description||'')}${p.schema?.enum?` <span class="muted">(${p.schema.enum.map(esc).join(' | ')})</span>`:''}</td></tr>`).join('')}</tbody></table></div>`:''}
      ${op.requestBody?`<h4>Тело запроса</h4><p class="muted">${op.requestBody.content['application/x-www-form-urlencoded']?'JSON или form-urlencoded':'JSON'}. Поля: ${fields(op.requestBody.content['application/json'].schema)}</p>`:''}
      <h4>Пример запроса</h4><pre class="code">${esc(op['x-request-example'])}</pre>
      <h4>Пример ответа</h4>${(() => {
        const [status, response]=Object.entries(op.responses).find(([code])=>code<300);
        const sample=example(response.content);
        return `<p class="muted">${status} · ${esc(response.description)}</p>${sample?`<pre class="code">${esc(sample)}</pre>`:''}`;
      })()}
      <h4>Ответы</h4><ul class="status-list">${Object.entries(op.responses).map(([code,r])=>`<li><span class="badge ${code<300?'green':code<500?'orange':''}">${code}</span> ${esc(r.description)}</li>`).join('')}</ul>
    </div></details>`;
  app.innerHTML=`<div class="narrow api-docs">
    <section class="catalog-top"><div><div class="eyebrow">Разработчикам / REST API v1</div><h1 class="page-title">API</h1><p class="muted">${esc(spec.info.description)}</p></div><a class="button secondary" href="/api/v1/openapi.json" target="_blank" rel="noopener">openapi.json</a></section>
    <section class="panel"><h3>Как начать</h3>
      <ol class="steps"><li>Базовый адрес: <code>${esc(location.origin)}/api/v1</code>.</li><li>Для скриптов выпустите токен в <a href="#/account">профиле</a> и передавайте его: <code>Authorization: Bearer opr_…</code>. Браузер приложения использует cookie-сессию.</li><li>Формат успешного ответа выбирается заголовком <code>Accept</code> или параметром <code>?format=json|xml|csv</code>.</li><li>Ошибки всегда приходят в <code>application/problem+json</code> с полями <code>status</code>, <code>detail</code>, <code>requestId</code>.</li><li>Списки отдают заголовки <code>X-Total-Count</code> и <code>Link</code>; изменения опроса принимают <code>If-Match</code> с ETag.</li></ol>
      <pre class="code">curl -H "Authorization: Bearer $TOKEN" \\
  "${esc(location.origin)}/api/v1/surveys?owner=me&format=csv"</pre></section>
    <div class="chips" role="group" aria-label="Разделы API"><button class="chip active" data-tag="">Все</button>${tags.map(t=>`<button class="chip" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    ${tags.map(tag=>`<section class="api-tag" data-section="${esc(tag)}"><div class="section-head"><h2>${esc(tag)}</h2><span class="muted">${operations.filter(o=>o.tags[0]===tag).length} метод(ов)</span></div>${operations.filter(o=>o.tags[0]===tag).map(endpoint).join('')}</section>`).join('')}
  </div>`;
  document.querySelectorAll('[data-tag]').forEach(b=>b.onclick=()=>{
    document.querySelectorAll('[data-tag]').forEach(x=>x.classList.toggle('active',x===b));
    document.querySelectorAll('[data-section]').forEach(s=>s.hidden=!!b.dataset.tag&&s.dataset.section!==b.dataset.tag);
  });
}
