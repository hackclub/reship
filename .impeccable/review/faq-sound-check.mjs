// Bounty slip on keys (? opens, Enter/Esc close, never opens the box) and the
// sound toggle in the top-right corner, on the scene and in the desk bar.
import {chromium} from '@playwright/test';
const out=process.argv[2]+'/', url=process.argv[3]||'http://127.0.0.1:5173/';
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors=[], log=(...a)=>console.log(...a);
try {
  for (const [name,w,h] of [['d',1280,800],['m',390,844]].filter(([n])=>!process.argv[4]||n===process.argv[4])) {
    const p=await (await b.newContext({viewport:{width:w,height:h}})).newPage();
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(url,{timeout:120000});
    await p.waitForFunction(()=>window.__reshipScene,null,{timeout:90000});
    await p.evaluate(()=>window.__reshipScene.setIntro(1));
    await p.waitForFunction(()=>!document.querySelector('#parcel').classList.contains('intro'));
    await p.waitForTimeout(600);
    await p.screenshot({path:out+name+'-corner.png',timeout:180000});
    const faqOpen=()=>p.evaluate(()=>document.querySelector('#bounty-faq').matches(':popover-open'));
    const pressed=()=>p.evaluate(()=>document.querySelector('#sound-toggle').getAttribute('aria-pressed'));
    await p.keyboard.press('Shift+Slash'); await p.waitForTimeout(700);
    log(name,'? opens:',await faqOpen(),'focus:',await p.evaluate(()=>document.activeElement.className));
    await p.screenshot({path:out+name+'-faq.png',timeout:180000});
    await p.mouse.click(w/2, h/2 - 60); // click slip text: focus leaves the button
    await p.keyboard.press('Enter'); await p.waitForTimeout(500);
    log(name,'Enter closes:',!(await faqOpen()),'box still closed:',!(await p.evaluate(()=>document.querySelector('#parcel').classList.contains('opening'))));
    await p.keyboard.press('Shift+Slash'); await p.waitForTimeout(500);
    await p.keyboard.press('Escape'); await p.waitForTimeout(500);
    log(name,'Esc closes:',!(await faqOpen()));
    const before=await pressed(); await p.keyboard.press('m'); log(name,'M toggles sound:',before,'->',await pressed());
    await p.keyboard.press('m');
  }
} finally { log('errors:',errors); await b.close(); }
