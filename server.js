import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DB_PATH || join(root, 'data', 'app.db');
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS surveys(id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id),title TEXT NOT NULL,description TEXT NOT NULL,category TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('draft','published','closed')),created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS questions(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,title TEXT NOT NULL,type TEXT NOT NULL CHECK(type IN ('radio','checkbox','text','textarea','rating')),required INTEGER NOT NULL,position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS options(id INTEGER PRIMARY KEY,question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,label TEXT NOT NULL,position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS responses(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS answers(id INTEGER PRIMARY KEY,response_id INTEGER NOT NULL REFERENCES responses(id) ON DELETE CASCADE,question_id INTEGER NOT NULL REFERENCES questions(id),value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS surveys_catalog ON surveys(status,category,created);
CREATE INDEX IF NOT EXISTS surveys_owner ON surveys(owner_id);
CREATE INDEX IF NOT EXISTS questions_survey ON questions(survey_id,position);
CREATE INDEX IF NOT EXISTS options_question ON options(question_id,position);
CREATE INDEX IF NOT EXISTS responses_survey ON responses(survey_id);
CREATE INDEX IF NOT EXISTS answers_response ON answers(response_id);
CREATE INDEX IF NOT EXISTS answers_question ON answers(question_id);`);
// Additive migration: preserve existing questions and collected answers.
if (!db.prepare('PRAGMA table_info(questions)').all().some(c=>c.name==='rating_config')) {
  db.exec('ALTER TABLE questions ADD COLUMN rating_config TEXT');
}
db.exec("UPDATE questions SET type='textarea' WHERE type='text'");
const defaultRating=title=>({labels:['1','2','3','4','5'],rows:[title]});
const categories = ['Образование','Технологии','Образ жизни','Работа','Развлечения','Другое'];
const query = (sql, ...args) => db.prepare(sql).all(...args);
const one = (sql, ...args) => db.prepare(sql).get(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const fail = (message, status=400) => { throw Object.assign(new Error(message), {status}); };
const clean = (value, max, label, required=true) => {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) fail(`Проверьте поле «${label}» (до ${max} символов).`);
  return value.trim();
};
export function validateSurvey(body) {
  const title=clean(body.title,160,'Название'), description=clean(body.description ?? '',2000,'Описание',false);
  if (!categories.includes(body.category)) fail('Выберите категорию.');
  if (!Array.isArray(body.questions) || !body.questions.length || body.questions.length>50) fail('Добавьте от 1 до 50 вопросов.');
  const questions=body.questions.map(q=>{
    if (!q || !['radio','checkbox','text','textarea','rating'].includes(q.type)) fail('Неизвестный тип вопроса.');
    const title=clean(q.title,500,'Вопрос');
    let options=[];
    if (['radio','checkbox'].includes(q.type)) {
      if (!Array.isArray(q.options) || q.options.length<2 || q.options.length>30) fail('Для выбора нужно от 2 до 30 вариантов.');
      options=q.options.map(o=>clean(o,300,'Вариант ответа'));
      if (new Set(options).size!==options.length) fail('Варианты ответа не должны повторяться.');
    }
    let rating=null;
    if(q.type==='rating') {
      const config=q.rating ?? defaultRating(title);
      if(!Array.isArray(config.labels) || config.labels.length<2 || config.labels.length>10) fail('В шкале должно быть от 2 до 10 оценок.');
      if(!Array.isArray(config.rows) || config.rows.length<1 || config.rows.length>20) fail('В таблице должно быть от 1 до 20 строк-вопросов.');
      rating={labels:config.labels.map(v=>clean(v,80,'Подпись оценки')),rows:config.rows.map(v=>clean(v,300,'Строка таблицы'))};
      if(new Set(rating.labels).size!==rating.labels.length) fail('Подписи оценок не должны повторяться.');
      if(new Set(rating.rows).size!==rating.rows.length) fail('Строки таблицы не должны повторяться.');
    }
    return {title,type:q.type==='text'?'textarea':q.type,required:!!q.required,options,rating};
  });
  return {title,description,category:body.category,questions};
}
function insertQuestions(id, questions) {
  questions.forEach((q,i)=>{
    const qid=Number(run('INSERT INTO questions(survey_id,title,type,required,position,rating_config) VALUES(?,?,?,?,?,?)',id,q.title,q.type,Number(q.required),i,q.rating?JSON.stringify(q.rating):null).lastInsertRowid);
    q.options.forEach((o,j)=>run('INSERT INTO options(question_id,label,position) VALUES(?,?,?)',qid,o,j));
  });
}
function transaction(fn) { db.exec('BEGIN'); try { const result=fn(); db.exec('COMMIT'); return result; } catch(e) {db.exec('ROLLBACK'); throw e;} }
function detail(id) {
  const survey=one('SELECT s.*,u.name AS author,(SELECT COUNT(*) FROM responses WHERE survey_id=s.id) AS responseCount FROM surveys s JOIN users u ON u.id=s.owner_id WHERE s.id=?',id);
  if (!survey) fail('Опрос не найден.',404);
  survey.questions=query('SELECT * FROM questions WHERE survey_id=? ORDER BY position',id).map(({rating_config,...q})=>({...q,required:!!q.required,rating:q.type==='rating'?(rating_config?JSON.parse(rating_config):defaultRating(q.title)):null,options:query('SELECT id,label FROM options WHERE question_id=? ORDER BY position',q.id)}));
  return survey;
}
export function validateAnswers(survey, input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) fail('Некорректные ответы.');
  if (Object.keys(input).some(k=>!survey.questions.some(q=>String(q.id)===k))) fail('Неизвестный вопрос.');
  return survey.questions.map(q=>{
    let value=input[q.id];
    const empty=value==null || value==='' || (typeof value==='string' && !value.trim()) || (Array.isArray(value) && !value.length);
    if (empty) { if (q.required) fail(`Ответьте на вопрос «${q.title}».`); return [q.id,null]; }
    if (q.type==='checkbox') {
      if (!Array.isArray(value) || new Set(value).size!==value.length || value.some(v=>!q.options.some(o=>o.id===v))) fail('Некорректный выбор вариантов.');
    } else if (q.type==='radio') { if (!q.options.some(o=>o.id===value)) fail('Выберите один из вариантов.'); }
    else if (q.type==='rating') {
      const config=q.rating ?? defaultRating(q.title);
      // A scalar from a previously opened single-row survey remains compatible.
      if(typeof value==='number' && config.rows.length===1) value={'0':value};
      if(!value || typeof value!=='object' || Array.isArray(value)) fail('Выберите оценки в таблице.');
      if(Object.keys(value).some(k=>!config.rows.some((_,i)=>String(i)===k))) fail('Неизвестная строка таблицы.');
      const selected={};
      config.rows.forEach((label,i)=>{
        const score=value[i];
        if(score==null || score==='') {if(q.required)fail(`Оцените строку «${label}».`);return;}
        if(!Number.isInteger(score) || score<1 || score>config.labels.length)fail(`Некорректная оценка для строки «${label}».`);
        selected[i]=score;
      });
      value=Object.keys(selected).length?selected:null;
    }
    else if (typeof value!=='string' || value.length>5000) fail('Текст ответа должен быть не длиннее 5000 символов.');
    return [q.id,value];
  });
}
const hashToken=t=>createHash('sha256').update(t).digest('hex');
const rates=new Map();
function rate(req,kind,limit) {
  const key=`${req.socket.remoteAddress}:${kind}`, now=Date.now();
  let item=rates.get(key);
  if (!item || item.until<now) { item={count:0,until:now+60000}; rates.set(key,item); }
  if (++item.count>limit) fail('Слишком много запросов. Попробуйте через минуту.',429);
}
setInterval(()=>{for(const [k,v] of rates) if(v.until<Date.now()) rates.delete(k);run('DELETE FROM sessions WHERE expires<?',Date.now());},60000).unref();
async function body(req) {
  let result='';
  for await (const chunk of req) { result+=chunk; if(Buffer.byteLength(result)>200000) fail('Слишком большой запрос.',413); }
  try {const parsed=JSON.parse(result || '{}'); if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) fail('Некорректный JSON.');return parsed;} catch {fail('Некорректный JSON.');}
}
function cookie(res,token,age) {res.setHeader('Set-Cookie',`session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${process.env.COOKIE_SECURE==='true'?'; Secure':''}`);}
const publicUser = u => ({id:u.id,name:u.name,email:u.email});
export const server=http.createServer(async(req,res)=>{
  const started=Date.now();
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  const send=(data,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data));};
  try {
    const url=new URL(req.url,'http://localhost'), path=url.pathname, method=req.method;
    if (!path.startsWith('/api/')) {
      if (method!=='GET' && method!=='HEAD') fail('Метод не поддерживается.',405);
      const assets={'/app.js':['app.js','text/javascript'],'/components.js':['components.js','text/javascript'],'/brand-animation.js':['brand-animation.js','text/javascript'],'/styles.css':['styles.css','text/css'],'/refinement.css':['refinement.css','text/css'],'/catalog-theme.css':['catalog-theme.css','text/css'],'/brand-animation.css':['brand-animation.css','text/css'],'/fonts/Tiny5-Regular.ttf':['fonts/Tiny5-Regular.ttf','font/ttf'],'/':['index.html','text/html']};
      const asset=assets[path]; if(!asset) fail('Страница не найдена.',404);
      res.setHeader('Content-Type',asset[1]+'; charset=utf-8');res.setHeader('Cache-Control',path==='/'?'no-cache':'public, max-age=300');res.end(readFileSync(join(root,'public',asset[0])));return;
    }
    res.setHeader('Cache-Control','no-store');
    if (!['GET','HEAD'].includes(method)) {
      const origin=req.headers.origin;
      if (origin && origin!==(process.env.APP_ORIGIN || `http://${req.headers.host}`)) fail('Недопустимый источник запроса.',403);
      if (!req.headers['content-type']?.startsWith('application/json')) fail('Ожидается application/json.',415);
    }
    const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('session='))?.slice(8);
    const user=token?one('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?',hashToken(token),Date.now()):null;
    const auth=()=>{if(!user) fail('Войдите в аккаунт.',401);};
    if(path==='/api/health' && method==='GET') {one('SELECT 1');send({status:'ok'});return;}
    if(path==='/api/me' && method==='GET') {send({user:user?publicUser(user):null});return;}
    if(path==='/api/categories' && method==='GET') {send(categories);return;}
    if(['/api/register','/api/login'].includes(path) && method==='POST') {
      rate(req,'auth',15); const b=await body(req), email=clean(b.email,254,'Email').toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Введите корректный email.');
      if(typeof b.password!=='string' || b.password.length<8 || b.password.length>128) fail('Пароль должен содержать от 8 до 128 символов.');
      let account;
      if(path==='/api/register') {
        const name=clean(b.name,80,'Имя'); if(one('SELECT id FROM users WHERE email=?',email)) fail('Этот email уже зарегистрирован.',409);
        const salt=randomBytes(16).toString('hex'), password=salt+':'+scryptSync(b.password,salt,64).toString('hex');
        const id=Number(run('INSERT INTO users(name,email,password) VALUES(?,?,?)',name,email,password).lastInsertRowid);account={id,name,email};
      } else {
        account=one('SELECT * FROM users WHERE email=?',email);
        const [salt,hash]=(account?.password || 'missing:'+ '0'.repeat(128)).split(':');
        if(!timingSafeEqual(scryptSync(b.password,salt,64),Buffer.from(hash,'hex')) || !account) fail('Неверный email или пароль.',401);
      }
      const session=randomBytes(32).toString('hex');run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)',hashToken(session),account.id,Date.now()+7*86400000);cookie(res,session,604800);send({user:publicUser(account)});return;
    }
    if(path==='/api/logout' && method==='POST') {if(token)run('DELETE FROM sessions WHERE token=?',hashToken(token));cookie(res,'',0);send({ok:true});return;}
    if(path==='/api/surveys' && method==='GET') {
      const mine=url.searchParams.get('mine')==='1'; if(mine)auth();
      const search=(url.searchParams.get('q')||'').trim().toLocaleLowerCase('ru'), category=url.searchParams.get('category');
      const sort=['popular','oldest'].includes(url.searchParams.get('sort'))?url.searchParams.get('sort'):'newest';
      const limit=Math.min(30,Math.max(1,Number.parseInt(url.searchParams.get('limit')||'12',10)||12));
      const rows=query(`SELECT s.*,u.name AS author,(SELECT COUNT(*) FROM questions WHERE survey_id=s.id) AS questionCount,(SELECT COUNT(*) FROM responses WHERE survey_id=s.id) AS responseCount FROM surveys s JOIN users u ON u.id=s.owner_id WHERE ${mine?'s.owner_id=?':"s.status='published'"} ORDER BY ${sort==='popular'?'responseCount DESC,':''} s.created ${sort==='oldest'?'ASC':'DESC'},s.id ${sort==='oldest'?'ASC':'DESC'}`,...(mine?[user.id]:[])).filter(s=>(!search || s.title.toLocaleLowerCase('ru').includes(search))&&(!category||s.category===category));
      const page=Math.max(1,Number.parseInt(url.searchParams.get('page')||'1',10)||1);send({items:rows.slice((page-1)*limit,page*limit),total:rows.length,page,pages:Math.ceil(rows.length/limit)});return;
    }
    if(path==='/api/surveys' && method==='POST') {
      auth();rate(req,'create',30);const s=validateSurvey(await body(req));
      const id=transaction(()=>{const id=Number(run("INSERT INTO surveys(owner_id,title,description,category,status) VALUES(?,?,?,?,'draft')",user.id,s.title,s.description,s.category).lastInsertRowid);insertQuestions(id,s.questions);return id;});send({id},201);return;
    }
    const match=path.match(/^\/api\/surveys\/(\d+)(?:\/(status|responses|results))?$/);
    if(match) {
      const id=Number(match[1]), action=match[2], survey=detail(id), owner=user?.id===survey.owner_id;
      if(!owner && survey.status==='draft') fail('Опрос не найден.',404);
      const own=()=>{auth();if(!owner)fail('Доступ разрешён только автору.',403);};
      if(!action && method==='GET') {send(survey);return;}
      if(!action && method==='PUT') {
        own();if(survey.responseCount)fail('После получения ответов менять вопросы нельзя. Создайте копию опроса.',409);
        const s=validateSurvey(await body(req));transaction(()=>{run('UPDATE surveys SET title=?,description=?,category=? WHERE id=?',s.title,s.description,s.category,id);run('DELETE FROM questions WHERE survey_id=?',id);insertQuestions(id,s.questions);});send({id});return;
      }
      if(!action && method==='DELETE') {own();transaction(()=>{run('DELETE FROM responses WHERE survey_id=?',id);run('DELETE FROM surveys WHERE id=?',id);});send({ok:true});return;}
      if(action==='status' && method==='PATCH') {own();const b=await body(req);if(!['draft','published','closed'].includes(b.status))fail('Некорректный статус.');run('UPDATE surveys SET status=? WHERE id=?',b.status,id);send({ok:true});return;}
      if(action==='responses' && method==='POST') {
        if(survey.status!=='published')fail('Опрос не принимает ответы.',409);rate(req,'responses',30);
        const answers=validateAnswers(survey,(await body(req)).answers);
        transaction(()=>{const rid=Number(run('INSERT INTO responses(survey_id) VALUES(?)',id).lastInsertRowid);for(const [qid,value] of answers) if(value!==null)run('INSERT INTO answers(response_id,question_id,value) VALUES(?,?,?)',rid,qid,JSON.stringify(value));});send({ok:true},201);return;
      }
      if(action==='results' && method==='GET') {
        own(); const results=survey.questions.map(q=>{
          const values=query('SELECT value FROM answers WHERE question_id=? ORDER BY id DESC',q.id).map(a=>JSON.parse(a.value));
          const options=q.options;
          const matrix=q.type==='rating'?q.rating.rows.map((label,i)=>{
            const scores=values.map(v=>typeof v==='number'?(i===0?v:null):v?.[i]).filter(v=>v!=null);
            return {label,answered:scores.length,counts:q.rating.labels.map((label,j)=>({id:j+1,label,count:scores.filter(v=>v===j+1).length}))};
          }):[];
          return {...q,answered:values.length,matrix,counts:options.map(o=>({...o,count:values.filter(v=>Array.isArray(v)?v.includes(o.id):v===o.id).length})),texts:['text','textarea'].includes(q.type)?values:[]};
        });send({survey,results});return;
      }
    }
    fail('Маршрут не найден.',404);
  } catch(e) {if(!e.status)console.error(e);send({error:e.status?e.message:'Внутренняя ошибка сервера.'},e.status||500);}
  finally {if(process.env.NODE_ENV!=='test')console.log(JSON.stringify({method:req.method,path:req.url?.split('?')[0],status:res.statusCode,ms:Date.now()-started}));}
});
if(process.argv[1]===fileURLToPath(import.meta.url)) server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1',()=>console.log('Опросник: http://localhost:'+(process.env.PORT||3000)));
