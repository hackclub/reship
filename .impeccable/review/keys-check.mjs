// Keyboard-only: Enter opens the box, the questions run on keys up to the
// required Hackatime step (signed out: "Sign in and connect"), Esc goes
// back and finally closes the box. flow-check.mjs covers connecting. Also moves the mouse to steer the lamp.
import {chromium} from '@playwright/test';
const out='/tmp/claude-1000/rs/';
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[];
try {
  const [name,w,h]=['d',1280,800];
  const ctx=await b.newContext({viewport:{width:w,height:h}});
  const p=await ctx.newPage(); p.on('pageerror',e=>errors.push(e.message)); p.on('console',m=>m.type()==='error'&&errors.push(m.text()));
  const title=()=>p.locator('.modal h2').textContent();
  const key=async k=>{const t=await title().catch(()=>null); await p.keyboard.press(k); if(t!==null) await p.waitForFunction(t=>document.querySelectorAll('.modal-inner').length===1&&document.querySelector('.modal h2')?.textContent!==t,t,{timeout:8000}).catch(()=>{});};
  await p.goto('http://127.0.0.1:5173/');
  await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000});
  await p.evaluate(()=>window.__reshipScene.setIntro(1));
  await p.waitForFunction(()=>!document.querySelector('#parcel').classList.contains('intro'));
  await p.screenshot({path:out+'k-hero.png'});
  await p.keyboard.press('Enter');
  await p.waitForFunction(()=>document.querySelector('#parcel').classList.contains('desk-open'),null,{timeout:180000});
  for (const t of [0,1,2]) { await p.screenshot({path:out+`k-lights${t}.png`}); }
  await p.waitForTimeout(1500);
  await p.mouse.move(150,150); await p.waitForTimeout(1500); await p.screenshot({path:out+'k-lamp-tl.png'});
  await p.mouse.move(1120,650); await p.waitForTimeout(1500); await p.screenshot({path:out+'k-lamp-br.png'});
  const seen=[await title()];
  await key('Enter'); seen.push(await title());
  await key('Enter'); seen.push(await title());
  await key('Enter'); seen.push(await title());
  // Search the program list, move down one, and Enter picks it and moves on.
  await p.waitForSelector('.pp-opt:not(.is-custom)');
  await p.keyboard.type('ter'); await p.keyboard.press('ArrowDown'); await p.waitForTimeout(200); await p.screenshot({path:out+'k-choice.png'});
  await key('Enter'); seen.push(await title());
  await p.keyboard.type('Tiny synth'); await p.keyboard.press('Tab'); await p.keyboard.type('github.com/x/y');
  await key('Enter'); seen.push(await title());
  const connect=await p.textContent('.modal-go span');
  await p.screenshot({path:out+'k-hackatime.png'});
  const program=await p.evaluate(()=>JSON.parse(localStorage.getItem('reship-label')).program);
  // Esc all the way back, then once more closes the box.
  for (let i=0;i<10;i++) await key('Escape');
  await p.waitForTimeout(1500);
  const closed=await p.evaluate(()=>!document.querySelector('#parcel').classList.contains('desk-open'));
  console.log(JSON.stringify({seen,program,connect,closed}));
  await ctx.close();
} finally { await b.close(); console.log('errors',errors); }
