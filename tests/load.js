// Read-only benchmark; start the app before running this script.
// Phases: catalogue page, Cyrillic search, survey detail and the API index; REQUESTS per phase, CONCURRENCY clients.
import { performance } from 'node:perf_hooks';
const base=(process.env.BASE_URL||'http://127.0.0.1:3000')+'/api/v1';
const total=Number(process.env.REQUESTS||1000),concurrency=Number(process.env.CONCURRENCY||20);
const first=(await (await fetch(base+'/surveys?limit=1')).json()).items[0];
const phases=[['GET /surveys','/surveys'],['GET /surveys?q=…','/surveys?q='+encodeURIComponent('опрос')],...(first?[['GET /surveys/{id}','/surveys/'+first.id]]:[]),['GET /categories','/categories']];
const report=[];let failed=0;
for(const [name,path] of phases){
  const latencies=[];let errors=0,next=0;const start=performance.now();
  await Promise.all(Array.from({length:concurrency},async()=>{while(next++<total){const t=performance.now();try{const r=await fetch(base+path);await r.text();if(!r.ok)errors++;}catch{errors++;}latencies.push(performance.now()-t);}}));
  const seconds=(performance.now()-start)/1000;latencies.sort((a,b)=>a-b);failed+=errors;
  report.push({phase:name,requests:latencies.length,concurrency,errors,seconds:+seconds.toFixed(2),rps:Math.round(latencies.length/seconds),p50ms:+latencies[Math.floor(latencies.length*.5)].toFixed(2),p95ms:+latencies[Math.floor(latencies.length*.95)].toFixed(2),p99ms:+latencies[Math.floor(latencies.length*.99)].toFixed(2)});
}
console.table(report);
if(failed)process.exitCode=1;
