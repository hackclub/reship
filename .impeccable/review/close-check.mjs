// Open (signed out) -> close: box reseals with a fresh tape roll, desk hidden.
import {chromium} from '@playwright/test';
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[];
try {
  const p=await b.newPage({viewport:{width:1280,height:800}}); p.on('pageerror',e=>errors.push(e.message));
  await p.goto('http://127.0.0.1:5173/');
  await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000});
  await p.evaluate(()=>window.__reshipScene.setIntro(1));
  await p.waitForFunction(()=>!document.querySelector('#parcel').classList.contains('intro'));
  await p.locator('#peel').click();
  await p.waitForFunction(()=>document.querySelector('#parcel').classList.contains('desk-open'),null,{timeout:180000});
  console.log('opened, url', new URL(p.url()).pathname);
  await p.locator('#close-box').click();
  await p.waitForFunction(()=>document.querySelector('#desk').hidden,null,{timeout:30000});
  await p.waitForFunction(()=>!document.querySelector('#parcel').classList.contains('intro'),null,{timeout:180000});
  console.log('closed, desk hidden, intro replayed, pill', await p.locator('#pill').isVisible());
} finally { await b.close(); console.log('errors',errors); }
