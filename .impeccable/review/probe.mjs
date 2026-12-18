import {chromium} from '@playwright/test';
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const t0=Date.now(); const log=(...a)=>console.log(((Date.now()-t0)/1000).toFixed(1)+'s',...a);
try {
  const p=await b.newPage({viewport:{width:1280,height:800}});
  p.on('console',m=>log('console',m.type(),m.text())); p.on('pageerror',e=>log('pageerror',e.message));
  await p.goto('http://127.0.0.1:5173'); log('loaded');
  for (let i=0;i<30;i++){ const r=await p.evaluate(()=>document.querySelector('#parcel').dataset.render||'none'); log('render',r); if(r!=='none')break; await p.waitForTimeout(3000);}
} finally { await b.close(); }
