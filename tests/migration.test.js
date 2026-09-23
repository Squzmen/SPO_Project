import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';

test('Existing text, five-point ratings and answers survive additive migration',async()=>{
  const dbPath=join(mkdtempSync(join(tmpdir(),'oprosnik-migration-')),'legacy.db');
  const old=new DatabaseSync(dbPath);
  old.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL);
    CREATE TABLE surveys(id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id),title TEXT NOT NULL,description TEXT NOT NULL,category TEXT NOT NULL,status TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE questions(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,title TEXT NOT NULL,type TEXT NOT NULL,required INTEGER NOT NULL,position INTEGER NOT NULL);
    CREATE TABLE responses(id INTEGER PRIMARY KEY,survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE answers(id INTEGER PRIMARY KEY,response_id INTEGER NOT NULL REFERENCES responses(id) ON DELETE CASCADE,question_id INTEGER NOT NULL REFERENCES questions(id),value TEXT NOT NULL);
    INSERT INTO users VALUES(1,'Автор','legacy@example.com','placeholder');
    INSERT INTO surveys VALUES(1,1,'Старый опрос','','Образование','published',CURRENT_TIMESTAMP);
    INSERT INTO questions VALUES(1,1,'Оценка','rating',1,0),(2,1,'Комментарий','text',0,1);
    INSERT INTO responses VALUES(1,1,CURRENT_TIMESTAMP);
    INSERT INTO answers VALUES(1,1,1,'5'),(2,1,2,'"Старый ответ"');`);
  old.prepare('UPDATE users SET password=? WHERE id=1').run('salt:'+scryptSync('legacy-password','salt',64).toString('hex'));old.close();
  process.env.DB_PATH=dbPath;process.env.NODE_ENV='test';
  const {server}=await import('../server.js');
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}/api`;
  try{
    const survey=await (await fetch(base+'/surveys/1')).json();
    assert.equal(survey.questions[1].type,'textarea');assert.deepEqual(survey.questions[0].rating,{labels:['1','2','3','4','5'],rows:['Оценка']});assert.equal(survey.responseCount,1);
    const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'legacy@example.com',password:'legacy-password'})});
    assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
    const results=await (await fetch(base+'/surveys/1/results',{headers:{Cookie:cookie}})).json();
    assert.equal(results.results[0].matrix[0].counts[4].count,1);assert.deepEqual(results.results[1].texts,['Старый ответ']);
    const response=await fetch(base+'/surveys/1/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers:{1:{0:3},2:'Новый ответ'}})});
    assert.equal(response.status,201);
    const final=await (await fetch(base+'/surveys/1/results',{headers:{Cookie:cookie}})).json();
    assert.equal(final.survey.responseCount,2);assert.equal(final.results[0].matrix[0].counts[4].count,1);assert.equal(final.results[0].matrix[0].counts[2].count,1);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
