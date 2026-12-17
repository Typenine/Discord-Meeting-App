import assert from "node:assert/strict";
import {chromium} from "playwright";
const SITE="https://discord-meeting-app.vercel.app";
let ready=false;
for(let i=0;i<15;i++){
 try{const r=await fetch(SITE+"/api/meeting-library",{method:"POST",headers:{Origin:SITE,"Content-Type":"application/json",Authorization:"Bearer "+"0".repeat(48)},body:JSON.stringify({type:"connectionStatus"}),signal:AbortSignal.timeout(10000)});if(r.status===404&&(await r.json()).error==="connection_expired"){ready=true;break;}}catch{}
 await new Promise(r=>setTimeout(r,5000));
}
assert.ok(ready,"Production gateway not reachable with expected authentication response");
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 await page.goto(SITE+"/");
 await page.getByRole("heading",{name:"Connect your browser"}).waitFor();
 await page.getByRole("button",{name:"Request browser access"}).waitFor();
 assert.equal(await page.locator('input[type="password"]').count(),0);
 const result=await page.evaluate(async()=>{const r=await fetch("/api/meeting-library",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+"0".repeat(48)},body:JSON.stringify({type:"connectionStatus"})});return {status:r.status,body:await r.json()};});
 assert.equal(result.status,404);assert.equal(result.body.error,"connection_expired");
 console.log("Production Chromium confirmed code-free UI and verified connection status gateway; no production requests were created and no private records accessed.");
}finally{await browser.close();}
