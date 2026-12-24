import assert from "node:assert/strict";
import {chromium} from "playwright";
import fs from "node:fs/promises";
import vm from "node:vm";
import http from "node:http";
import path from "node:path";
const root=process.cwd();
const web=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,"http://localhost").pathname;
  const rel=pathname==='/' ? 'index.html' : /^\/(ru|et|en)\/?$/.test(pathname) ? 'index.html' : pathname.slice(1);
  try {
    const file=path.resolve(root,rel); if (!file.startsWith(root+path.sep)) throw Error("bad path");
    const data=await fs.readFile(file);
    const type={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css'}[path.extname(file)]||'application/octet-stream';
    res.writeHead(200,{'content-type':type+'; charset=utf-8'});res.end(data);
  } catch {res.writeHead(404);res.end();}
});
await new Promise(r=>web.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+web.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const clicks=[];
try {
 for (const [lang,expected] of [['ru','При записи'],['et','Broneerimisel'],['en','When booking']]) {
   const context=await browser.newContext({viewport:{width:375,height:720},isMobile:true,hasTouch:true});
   const page=await context.newPage();
   await page.route('**/*',async route=>{
     const u=route.request().url();
     if (u.startsWith(origin)) return route.continue();
     if (u.includes('/rest/v1/')) {
       const p=route.request().postDataJSON?.();
       if(u.includes('/rpc/client_record_consent')||u.includes('/rpc/marketing_email_unsubscribe')) clicks.push({u,p});
       return route.fulfill({json:u.includes('/rpc/public_site_booking_panel_enabled')||u.includes('/rpc/marketing_email_unsubscribe')?true:[]});
     }
     return route.abort();
   });
   await page.goto(origin+'/'+lang+'/');
   const cookie=page.locator('#alsnn-email-opt-in');
   const booking=page.locator('#booking-form [name="email_marketing_consent"]');
   await cookie.waitFor({state:'visible'});
   assert.equal(await cookie.isChecked(),false);
   assert.equal(await booking.isChecked(),false);
   assert.match(await page.locator('label[for="alsnn-email-opt-in"]').innerText(),new RegExp(expected));
   await page.locator('.alsnn-consent__actions .alsnn-btn--primary').click();
   assert.equal(await booking.isChecked(),false,'Accept all cookies is not email consent');
   await page.evaluate(()=>window.AlesSannaConsent.openSettings());
   await cookie.check();
   await page.locator('.alsnn-consent__actions .alsnn-btn--ghost').click();
   assert.equal(await booking.isChecked(),true,'Explicit choice transfers only to the booking checkbox');
   const categories=await page.evaluate(()=>window.AlesSannaConsent.getConsent().categories);
   assert.deepEqual(categories,['essential']);
   assert.equal(clicks.some(x=>x.u.includes('public_book_chain')),false);
   await page.reload();
   assert.equal(await booking.isChecked(),false,'No implicit opt-in across page reload');
   await context.close();
 }
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.route('**/*',async route=>{
   if(route.request().url().startsWith(origin)) return route.continue();
   if(route.request().url().includes('marketing_email_unsubscribe')) {
     clicks.push({u:route.request().url(),p:route.request().postDataJSON()});
     return route.fulfill({json:true});
   }
   return route.abort();
 });
 await page.goto(origin+'/unsubscribe.html?lang=ru#00000000-0000-4000-8000-000000000001');
 assert.equal(clicks.some(x=>x.u.includes('marketing_email_unsubscribe')),false,'No unsubscribe on page load');
 await page.locator('#unsubscribe').click();
 await page.locator('#status').getByText('Вы отписались от рассылки.').waitFor();
 assert.equal(clicks.at(-1).p.p_token,'00000000-0000-4000-8000-000000000001');
 await context.close();
 // Execute the real booking RPC selection function against a controlled fixture.
 const code=await fs.readFile('script.js','utf8');
 const start=code.indexOf('function trySubmitViaBookChain('),end=code.indexOf('/* Сервер: POST /api/public/bookings',start);
 const requests=[];
 const scope={globalThis:{__SITE_BOOKING_CHAIN__:{getItems:()=>[{serviceId:'dummy'}],clear(){}}},getSalonSupabaseCfg:()=>({url:'https://test.invalid',key:'dummy'}),selectedKey:'2027-01-01',timeSelect:{value:'12:00'},buildChainStartIso:()=>new Date().toISOString(),chainBookingPayload:()=>({p_source:'public_site',p_created_by_staff_id:null,p_client_email:'test@example.invalid'}),fetch:async(url,opts)=>{requests.push({url,body:JSON.parse(opts.body)});return {status:200,json:async()=>({ok:true})}},showToast(){},bookingSuccessMessageWithPriceNote(){},bookingForm:{reset(){}},invalidateMonthCache(){},clearSelection(){},renderCalendar(){}};
 vm.createContext(scope);vm.runInContext(code.slice(start,end),scope);
 await scope.trySubmitViaBookChain('N','P','','test@example.invalid',false);
 await scope.trySubmitViaBookChain('N','P','','test@example.invalid',true);
 assert.match(requests[0].url,/public_book_chain$/);
 assert.equal(requests[0].body.p_email_consent,undefined);
 assert.match(requests[1].url,/public_book_chain_with_email_consent$/);
 assert.equal(requests[1].body.p_email_consent,true);
 assert.equal(requests[1].body.p_source,undefined);
 console.log('PASS: RU/ET/EN mobile banner, independent cookie choices, fresh default, unsubscribe confirmation, original/new booking RPC routing (mocked)');
} finally {await browser.close();web.close();}
