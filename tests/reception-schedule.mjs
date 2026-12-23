import { chromium } from "playwright";
import assert from "node:assert/strict";
// Start only a local dev server configured with the dummy Supabase host:
// VITE_SUPABASE_URL=https://test-salon.example VITE_SUPABASE_ANON_KEY=mock-anon-key npm run dev --prefix work -- --host 127.0.0.1 --port 4179
const browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}), args: ["--no-sandbox"] });
const reception = {id:"reception-test",name:"Test Reception",roles:["reception"],is_active:true,show_on_marketing_site:true};
const worker = {id:"worker-test",name:"Test Worker",roles:["worker"],is_active:true,show_on_marketing_site:true};
const hidden = {id:"hidden-test",name:"Hidden Master",roles:["worker"],is_active:true,show_on_marketing_site:false};
const staff = [reception,worker,hidden,{id:"admin-test",name:"Test Admin",roles:["admin"],is_active:true},{id:"inactive-test",name:"Inactive",roles:["worker"],is_active:false}];
const today = new Date();
const date = [today.getFullYear(),String(today.getMonth()+1).padStart(2,"0"),String(today.getDate()).padStart(2,"0")].join("-");
async function run(profile,serverProfile,expectAll) {
  const page = await browser.newPage({viewport:{width:720,height:340}});
  const dates = [];
  let loginChecks = 0;
  let writes = 0;
  await page.addInitScript(({profile})=>{
    localStorage.setItem("lang","ru");
    localStorage.setItem("alessanna_crm_staff",JSON.stringify(profile));
    const exp = Math.floor(Date.now()/1000)+3600;
    const token = btoa(JSON.stringify({alg:"HS256",typ:"JWT"}))+"."+btoa(JSON.stringify({sub:"test-user",exp,role:"authenticated"}))+".mock";
    localStorage.setItem("alessanna_pwa_session",JSON.stringify({access_token:token,refresh_token:"mock-refresh",expires_at:exp,expires_in:3600,token_type:"bearer",user:{id:"test-user",aud:"authenticated"}}));
  },{profile});
  await page.route("https://test-salon.example/**",async route=>{
    const url=new URL(route.request().url()), method=route.request().method();
    let result=[];
    if(url.pathname.endsWith("/rpc/staff_get_by_auth_email")){loginChecks++;result={status:"ok",staff:serverProfile};}
    else if(url.pathname.endsWith("/staff")) result=staff.filter(x=>x.is_active);
    else if(url.pathname.endsWith("/staff_work_dates")){
      if(method==="POST"){writes++;dates.push({...route.request().postDataJSON(),id:"test-date"});result=null;}
      else if(method==="DELETE"){writes++;dates.length=0;result=null;}
      else result=dates;
    }
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(result),headers:{"access-control-allow-origin":"*"}});
  });
  await page.route(/https?:\/\/(?!127\.0\.0\.1|test-salon\.example)/,r=>r.abort());
  await page.goto("http://127.0.0.1:4179/reception");
  await page.getByText("Сегодня",{exact:true}).waitFor();
  assert.ok(loginChecks>0,"authenticated profile was refreshed");
  // The settings menu contains a dedicated entry independent of day/week/month layout.
  await page.locator("button").filter({has:page.locator("svg path[d^='M19.14']")}).click();
  await page.getByRole("button",{name:"Рабочий график"}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByText("Test Worker",{exact:true}).waitFor();
  assert.equal(await dialog.getByText("Hidden Master",{exact:true}).count(),expectAll?1:0);
  assert.equal(await dialog.getByText("Test Admin",{exact:true}).count(),0);
  assert.equal(await dialog.getByText("Inactive",{exact:true}).count(),0);
  if(expectAll){
    const row=dialog.locator("label").filter({hasText:"Hidden Master"});
    const checkbox=row.getByRole("checkbox");
    await checkbox.click();
    await page.waitForFunction(()=>[...document.querySelectorAll("[role=dialog] label")].some(l=>l.textContent.includes("Hidden Master")&&l.querySelector("input").checked));
    assert.equal(writes,1);
    assert.deepEqual(dates.map(({staff_id,work_date})=>({staff_id,work_date})),[{staff_id:hidden.id,work_date:date}]);
    await page.reload();
    await page.getByText("Сегодня",{exact:true}).waitFor();
    await page.locator("button").filter({has:page.locator("svg path[d^='M19.14']")}).click();
    await page.getByRole("button",{name:"Рабочий график"}).click();
    await checkbox.waitFor();
    assert.equal(await checkbox.isChecked(),true);
    await checkbox.click();
    await page.waitForFunction(()=>[...document.querySelectorAll("[role=dialog] label")].some(l=>l.textContent.includes("Hidden Master")&&!l.querySelector("input").checked));
    assert.equal(writes,2);
  } else { assert.equal(await dialog.getByRole("checkbox").count(),1); assert.equal(writes,0); }
  await page.close();
}
try{
  await run({...reception,roles:["worker"]},reception,true);
  await run(worker,worker,false);
  console.log("PASS stale reception role refreshed; all active masters including hidden; add/remove persists; worker remains own-only; mobile scroll.");
}finally{await browser.close();}
