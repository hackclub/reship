// Onboarding with Hackatime, end to end, against a production build served
// by server/index.js and the mock in hackatime-mock.mjs. WebGL is switched
// off so the desk opens from the flat fallback quickly.
//   bun run build && bun .impeccable/review/hackatime-mock.mjs &
//   PORT=8788 PUBLIC_URL=http://127.0.0.1:8788 DATA_DIR=/tmp/rs-data SESSION_SECRET=test-secret-for-ht \
//     HACKATIME_URL=http://127.0.0.1:8790 HACKATIME_CLIENT_ID=test-id HACKATIME_CLIENT_SECRET=test-secret \
//     HCA_CLIENT_ID=x HCA_CLIENT_SECRET=y bun --env-file <airtable.env> server/index.js &
//   VP=d node .impeccable/review/flow-check.mjs     (VP=m for mobile; use a fresh DATA_DIR per run)
// Signed in with a minted session: connect -> mock consent -> back on the
// projects step -> estimate -> wish -> label -> submitted with tracked time.
import {createRequire} from 'node:module';
import {createHmac} from 'node:crypto';
const {chromium}=createRequire('/home/lioness/Projects/HackClub/reship/package.json')('@playwright/test');
const out=process.env.OUT||'/tmp/claude-1000/rs/';
const B=process.env.BASE||'http://127.0.0.1:8788';
const SECRET=process.env.SESSION_SECRET||'test-secret-for-ht';
const seal=(d)=>{const body=Buffer.from(JSON.stringify(d)).toString('base64url');return body+'.'+createHmac('sha256',SECRET).update(body).digest('base64url');};
const session=seal({sub:'test-user-1',name:'Test Person',nickname:'Test',slackId:process.env.SLACK||'U123',exp:Date.now()+864e5});
const b=await chromium.launch({args:['--no-sandbox','--disable-webgl','--disable-3d-apis']});
const errors=[];const L={};
const name=process.env.VP||'d'; const [w,h]=name==='m'?[390,844]:[1280,800];
const ctx=await b.newContext({viewport:{width:w,height:h}});
await ctx.addCookies([{name:'reship_session',value:encodeURIComponent(session),url:B}]);
await ctx.addInitScript(()=>{ if(location.pathname==='/'&&!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('reship-intro-seen','1');localStorage.setItem('reship-label',JSON.stringify({program:'Terra',project:'Terminal Pet',projectUrl:'https://github.com/x/terminal-pet'}));} });
const p=await ctx.newPage(); p.on('pageerror',e=>errors.push(e.message)); p.on('console',m=>m.type()==='error'&&!/WebGL/.test(m.text())&&errors.push(m.text()));
const title=()=>p.locator('.modal h2').textContent();
const waitTitle=async(t)=>p.waitForFunction(t=>document.querySelectorAll('.modal-inner').length===1&&document.querySelector('.modal h2')?.textContent===t,t,{timeout:20000});
const shot=async n=>{await p.waitForTimeout(450);await p.locator('#modal').screenshot({path:out+`${n}-${name}.png`});};
await p.goto(B+'/');
await p.waitForFunction(()=>document.querySelector('#parcel').dataset.render==='fallback',null,{timeout:30000});
await p.waitForTimeout(400); await p.keyboard.press('Enter');
await p.waitForFunction(()=>document.querySelector('#parcel').classList.contains('desk-open'),null,{timeout:30000});
await waitTitle('Connect Hackatime'); L.first=await title(); L.count=await p.textContent('.modal-count'); L.btn=await p.textContent('.modal-go span');
await shot('1-connect');
await p.keyboard.press('Enter');
await p.waitForURL(/\/dashboard/,{timeout:20000});
L.afterConnectUrl=p.url();
await waitTitle('Where did Hackatime track it?');
L.rows=await p.$$eval('.ht-opt',e=>e.map(x=>x.textContent.replace(/\s+/g,' ').trim()));
L.prechecked=await p.$$eval('.ht-opt input:checked',e=>e.map(x=>x.value));
L.sum=await p.textContent('.ht-sum');
L.focus=await p.evaluate(()=>document.activeElement?.value);
await shot('2-projects');
await p.keyboard.press('ArrowDown'); await p.keyboard.press('Space'); await p.waitForTimeout(100);
L.afterSpace={checked:await p.$$eval('.ht-opt input:checked',e=>e.map(x=>x.value)),sum:await p.textContent('.ht-sum')};
await shot('3-two');
await p.keyboard.press('Enter');
await waitTitle('How many hours went into it?');
L.tracked=await p.textContent('.ht-tracked'); L.hoursLabel=await p.textContent('.field-hours span');
await p.keyboard.type('40'); await shot('4-hours');
await p.keyboard.press('Enter');
await waitTitle('What do you want for it?');
await p.keyboard.type('A soldering iron'); await p.keyboard.press('Enter');
await waitTitle('Your shipping label');
L.label=await p.$$eval('.sl-rows div',e=>e.map(x=>x.textContent.replace(/\s+/g,' ').trim()));
await shot('5-label');
await p.keyboard.press('Enter');
await waitTitle('Submitted');
L.done=await p.$$eval('.sl-rows div',e=>e.map(x=>x.textContent.replace(/\s+/g,' ').trim()));
L.api=await p.evaluate(async()=>(await (await fetch('/api/reships')).json()).reships[0]);
await shot('6-done');
console.log(JSON.stringify(L,null,1)); console.log('errors',errors); await b.close();
