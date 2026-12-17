import assert from "node:assert/strict";
import {chromium} from "playwright";
const SITE="https://discord-meeting-app.vercel.app";
let ready=false;
for(let i=0;i<15;i++){
 try{const r=await fetch(SITE+"/api/meeting-library",{method:"POST",headers:{Origin:SITE,"Content-Type":"application/json"},body:JSON.stringify({type:"list"}),signal:AbortSignal.timeout(10000)});if(r.status===401&&(await r.json()).error==="library_sign_in_required"){ready=true;break;}}catch{}
 await new Promise(r=>setTimeout(r,5000));
}
assert.ok(ready,"Production gateway not reachable with expected authentication response");
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 await page.goto(SITE+"/");
 await page.getByRole("heading",{name:"Connect your browser"}).waitFor();
 await page.getByPlaceholder("Paste code from Discord").fill("0".repeat(48));
 const result=page.waitForResponse(r=>r.url()===SITE+"/api/meeting-library"&&r.request().method()==="POST");
 await page.getByRole("button",{name:"Connect browser",exact:true}).click();
 const response=await result;assert.equal(response.status(),403);assert.equal((await response.json()).error,"invalid_pairing_code");
 await page.getByRole("alert").getByText("That code is invalid, expired or already used.",{exact:false}).waitFor();
 console.log("Production Chromium reached the website gateway and the real Worker rejected a fake pairing code normally. No private data was accessed.");
}finally{await browser.close();}
