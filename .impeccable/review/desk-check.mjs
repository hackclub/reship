// Signed-out pull-to-open and signed-in /dashboard, desktop + mobile.
// Mints a dev session with SESSION_SECRET from the env (never printed).
import {chromium} from '@playwright/test';
import {createHmac} from 'node:crypto';
const out='/tmp/claude-1000/rs/';
const secret=process.env.SESSION_SECRET;
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[];
const ready=async p=>{await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000});};
try {
  for (const [name,w,h] of [['d',1280,800],['m',390,844]]) {
    const ctx=await b.newContext({viewport:{width:w,height:h}});
    const p=await ctx.newPage(); p.on('pageerror',e=>errors.push(e.message));
    await p.goto('http://127.0.0.1:5173/'); await ready(p);
    await p.evaluate(()=>window.__reshipScene.setIntro(1));
    await p.waitForFunction(()=>!document.querySelector('#parcel').classList.contains('intro'));
    await p.waitForTimeout(700);
    await p.screenshot({path:out+`hero-${name}.png`});
    await p.locator('#peel').click();
    await p.waitForFunction(()=>document.querySelector('#parcel').classList.contains('desk-open'),null,{timeout:180000});
    await p.waitForTimeout(1500);
    await p.screenshot({path:out+`out-${name}.png`});
    const body=Buffer.from(JSON.stringify({sub:'u1',name:'Ada Lovelace',nickname:'Ada',exp:Date.now()+3600e3})).toString('base64url');
    await ctx.addCookies([{name:'reship_session',value:`${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`,url:'http://127.0.0.1:5173'}]);
    const q=await ctx.newPage(); q.on('pageerror',e=>errors.push(e.message));
    await q.goto('http://127.0.0.1:5173/dashboard'); await ready(q);
    await q.waitForFunction(()=>document.querySelector('#parcel').classList.contains('desk-open'),null,{timeout:60000});
    await q.waitForTimeout(1500);
    await q.screenshot({path:out+`in-${name}.png`});
    await ctx.close();
  }
} finally { await b.close(); console.log('errors',errors); }
