const effects=[null,'pulse','dots','question'];
const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function pickBrandEffect(randomValue){
  return effects[Math.min(3,Math.floor(randomValue*4))];
}

export async function playBrandAnimation(dot,effect){
  if(!dot || dot.dataset.phase || !effects.includes(effect) || effect===null || reducedMotion())return false;
  dot.dataset.phase=effect;
  try{
    await new Promise(resolve=>setTimeout(resolve,3333));
  }finally{
    delete dot.dataset.phase;
  }
  return true;
}

export function installBrandAnimation(dot){
  return setInterval(()=>{
    if(document.hidden || reducedMotion())return;
    const effect=pickBrandEffect(Math.random());
    if(effect)void playBrandAnimation(dot,effect);
  },10000);
}
