import {chromium} from '@playwright/test';
const [,, out, w, h, list] = process.argv;
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const t0=Date.now(); const log=(...a)=>console.log(((Date.now()-t0)/1000).toFixed(1)+'s',...a);
try {
  const p=await b.newPage({viewport:{width:+w,height:+h}});
  p.on('pageerror',e=>log('pageerror',e.message)); p.on('console',m=>{if(m.type()==='error'||m.type()==='warning')log(m.type(),m.text())});
  await p.goto('http://127.0.0.1:5173');
  await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000}); log('ready');
  const mode=process.env.INTRO?'setIntro':'setProgress';
  if(mode==='setProgress') await p.evaluate(()=>window.__reshipScene.setIntro(1));
  for (const v of list.split(',')) {
    await p.evaluate(a=>new Promise(r=>{const [v,m]=a.split('|');window.__reshipScene[m](+v,true);requestAnimationFrame(()=>requestAnimationFrame(r))}),[v,mode].join('|')).catch(e=>log(e.message));
    log('frame',v);
    await p.screenshot({path:`${out}-${v}.png`}); log('shot',v);
  }
} finally { await b.close(); }
