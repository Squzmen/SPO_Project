// Optional focused visual test. Uses the same Playwright environment as browser.js.
import { pathToFileURL } from 'node:url';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if(!process.env.PLAYWRIGHT_MODULE)throw new Error('Set PLAYWRIGHT_MODULE to playwright/index.mjs.');
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE));
process.env.DB_PATH=join(mkdtempSync(join(tmpdir(),'oprosnik-brand-')),'brand.db');process.env.NODE_ENV='test';
const {server}=await import('../server.js');
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('header .brand-dot').waitFor();await page.evaluate(()=>document.fonts.ready);
  await page.evaluate(()=>{Math.random=()=>0;}); // Suppress the automatic chance during manual phase checks.
  mkdirSync('docs/screenshots',{recursive:true});
  const dot=page.locator('header .brand-dot');
  const initial=await dot.locator('.brand-pulse').evaluate(el=>({color:getComputedStyle(el).backgroundColor,radius:getComputedStyle(el).borderRadius}));
  assert.equal(initial.color,'rgb(182, 99, 44)');assert.equal(initial.radius,'0px');
  await page.locator('header .brand').screenshot({path:'docs/screenshots/brand-default.png'});
  for(const effect of ['pulse','dots','question']){
    const started=Date.now();
    await page.evaluate(effect=>{void import('/brand-animation.js?v=9').then(m=>m.playBrandAnimation(document.querySelector('header .brand-dot'),effect));},effect);
    await page.locator(`header .brand-dot[data-phase="${effect}"]`).waitFor({timeout:1500});
    if(effect==='pulse'){
      await page.waitForTimeout(850);
      const color=await dot.locator('.brand-pulse').evaluate(el=>getComputedStyle(el).backgroundColor);
      const channels=color.match(/\d+/g).map(Number);
      assert.ok(channels[0]>=40&&channels[0]<=45&&channels[1]===40&&channels[2]===35,`expected a nearly black blink, got ${color}`);
    }else if(effect==='dots'){
      await page.waitForTimeout(1300);
      const squares=await dot.locator('.brand-dots i').evaluateAll(els=>els.map(el=>({radius:getComputedStyle(el).borderRadius,animation:getComputedStyle(el).animationName})));
      assert.equal(squares.length,3);assert.ok(squares.every(s=>s.radius==='0px'&&s.animation==='brand-bounce'));
    }else{
      await page.waitForTimeout(2700);
      assert.match(await dot.locator('.brand-question').evaluate(el=>getComputedStyle(el).fontFamily),/Tiny5/);
    }
    const box=await page.locator('header .brand').boundingBox();
    await page.screenshot({path:`docs/screenshots/brand-${effect}.png`,clip:{x:box.x,y:box.y,width:box.width+25,height:box.height+8}});
    await page.locator('header .brand-dot[data-phase]').waitFor({state:'detached',timeout:6000});
    const elapsed=Date.now()-started;assert.ok(elapsed>=3250&&elapsed<4500,`${effect} lasted ${elapsed} ms`);
  }
  const reduced=await browser.newPage({reducedMotion:'reduce',viewport:{width:320,height:720}});
  await reduced.goto(base);await reduced.locator('header .brand-dot').waitFor();
  assert.equal(await reduced.evaluate(async()=>{const m=await import('/brand-animation.js?v=9');return m.playBrandAnimation(document.querySelector('header .brand-dot'),'dots');}),false);
  assert.equal(await reduced.locator('header .brand-dot').getAttribute('data-phase'),null);
  assert.equal(await reduced.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  console.log('Independent 3.33-second square-dot, three-dot and pixel-question effects passed; reduced motion respected.');
}finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
