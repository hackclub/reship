// Loads the page and screenshots the real intro at wall-clock times.
import {chromium} from '@playwright/test';
const [,, out, w, h, times] = process.argv;
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try {
  const p=await b.newPage({viewport:{width:+w,height:+h}});
  p.on('pageerror',e=>console.log('pageerror',e.message));
  await p.goto('http://127.0.0.1:5173');
  await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000});
  const t0=Date.now();
  for (const t of times.split(',').map(Number)) {
    await p.waitForTimeout(Math.max(0,t-(Date.now()-t0)));
    await p.screenshot({path:`${out}-${t}.png`});
    console.log(t, await p.evaluate(()=>[document.querySelector('#parcel').className, getComputedStyle(document.querySelector('.dock')).opacity, document.querySelector('.dock').inert].join(' ')));
  }
} finally { await b.close(); }
