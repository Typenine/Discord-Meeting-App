import assert from "node:assert/strict";
import {chromium} from "playwright";
const SITE="https://discord-meeting-app.vercel.app";
let ready=false;
for(let i=0;i<20;i++){
 try{const r=await fetch(SITE+"/api/meeting-library",{method:"POST",headers:{Origin:SITE,"Content-Type":"application/json"},body:JSON.stringify({type:"authStatus"}),signal:AbortSignal.timeout(10000)});if(r.ok&&typeof (await r.json()).configured==="boolean"){ready=true;break;}}catch{}
 await new Promise(r=>setTimeout(r,5000));
}
assert.ok(ready,"Production PIN gateway not reachable");
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 await page.goto(SITE+"/");
 await page.getByRole("heading",{name:"Commissioner sign-in"}).waitFor();
 const result=await page.evaluate(async()=>{const r=await fetch("/api/meeting-library",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"authStatus"})});return {status:r.status,body:await r.json()};});
 assert.equal(result.status,200);assert.equal(typeof result.body.configured,"boolean");
 assert.equal(await page.getByText("Request browser access",{exact:true}).count(),0);
 assert.equal(await page.getByText("Connect your browser",{exact:true}).count(),0);
 if(result.body.configured)await page.getByPlaceholder("Enter PIN",{exact:true}).waitFor();
 else await page.getByText("Open your private setup link once to choose a PIN.",{exact:true}).waitFor();
 console.log("Production Chromium verified PIN interface and shared gateway without reading meeting records.");
}finally{await browser.close();}
