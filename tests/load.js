// Read-only benchmark; start the app before running this script.
import { performance } from 'node:perf_hooks';
const base=process.env.BASE_URL||'http://127.0.0.1:3000';
const latencies=[];let errors=0;
const start=performance.now();
await Promise.all(Array.from({length:20},async()=>{for(let i=0;i<50;i++){const t=performance.now();try{const r=await fetch(base+'/api/surveys');await r.text();if(!r.ok)errors++;}catch{errors++;}latencies.push(performance.now()-t);}}));
const duration=performance.now()-start;latencies.sort((a,b)=>a-b);
console.log(JSON.stringify({requests:latencies.length,concurrency:20,errors,seconds:+(duration/1000).toFixed(2),requestsPerSecond:Math.round(latencies.length/duration*1000),p50ms:+latencies[Math.floor(latencies.length*.5)].toFixed(2),p95ms:+latencies[Math.floor(latencies.length*.95)].toFixed(2)},null,2));
if(errors)process.exitCode=1;
