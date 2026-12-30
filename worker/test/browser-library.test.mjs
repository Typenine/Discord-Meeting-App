import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {resolve,extname} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {Miniflare} from "miniflare";
import {createLibraryGateway} from "../../client/api/meeting-library.js";
const root=fileURLToPath(new URL("../../",import.meta.url));
const SITE="https://discord-meeting-app.vercel.app";
const setupToken="a".repeat(64),testPin="482631",setupDigest=createHash("sha256").update(setupToken).digest("hex");
const APP="1467595700689703012",GUILD="1199011942854049956",HOST="123456789012345681",CHANNEL="123456789012345682";
const keys=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const mf=new Miniflare({modules:true,modulesRoot:root,scriptPath:resolve(root,"worker/src/index.mjs"),modulesRules:[{type:"ESModule",include:["**/*.mjs","**/*.js"]}],compatibilityDate:"2025-01-01",bindings:{DISCORD_CLIENT_ID:APP,DISCORD_PUBLIC_KEY:Buffer.from(await crypto.subtle.exportKey("raw",keys.publicKey)).toString("hex"),DISCORD_GUILD_IDS:GUILD,HOST_USER_IDS:HOST,MEETING_PIN_SETUP_DIGEST:setupDigest},durableObjects:{DISCORD_MEETING_ROOM:{className:"DiscordMeetingRoom",useSQLite:true},MEETING_ROOM:{className:"MeetingRoom",useSQLite:true}}});
const instanceId="browser-test-"+crypto.randomUUID();
async function activity(action){
 const now=Math.floor(Date.now()/1000),payload=Buffer.from(JSON.stringify({application_id:APP,user_id:HOST,guild_id:GUILD,channel_id:CHANNEL,created_at:now,expires_at:now+3600})),sig=await crypto.subtle.sign("Ed25519",keys.privateKey,payload);
 const res=await mf.dispatchFetch("https://worker.test/meeting-api/api/discord-native/state",{method:"POST",headers:{"Content-Type":"application/json","X-Signature-Ed25519":Buffer.from(sig).toString("base64"),"X-Signature-Timestamp":String(now),"X-Discord-Proxy-Payload":payload.toString("base64")},body:JSON.stringify({...action,instanceId})});
 const data=await res.json();assert.equal(res.status,200,data.error);return data;
}
const gateway=createLibraryGateway((url,init)=>mf.dispatchFetch("https://worker.test"+new URL(url).pathname,init));
const dist=resolve(root,"client/dist");
let local, browser, context;
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,"http://localhost").pathname;
  if(path==="/api/meeting-library"){
   assert.equal(req.headers.origin,local);
   let body="";for await(const chunk of req)body+=chunk;
   await gateway({method:req.method,headers:{...req.headers,origin:SITE},body},{setHeader:(k,v)=>res.setHeader(k,v),status(n){res.statusCode=n;return this;},json(data){res.end(JSON.stringify(data));return this;}});
   return;
  }
  const filename=resolve(dist,path==="/"?"index.html":"."+path);
  if(!filename.startsWith(dist+"/")){res.writeHead(403);res.end();return;}
  const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".png":"image/png",".svg":"image/svg+xml",".webp":"image/webp"};
  res.setHeader("Content-Type",mime[extname(filename)]||"application/octet-stream");res.end(await readFile(filename));
 }catch{res.statusCode=500;res.end();}
});
try{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));local="http://127.0.0.1:"+server.address().port;
 browser=await chromium.launch({headless:true});context=await browser.newContext();
 await context.route("**/*",route=>new URL(route.request().url()).origin===local?route.continue():route.abort());
 const page=await context.newPage();
 await page.goto(local+"/#setup="+setupToken);
 await page.getByRole("heading",{name:"Choose your commissioner PIN"}).waitFor();
 await page.getByPlaceholder("Enter PIN",{exact:true}).fill(testPin);
 await page.getByPlaceholder("Confirm PIN",{exact:true}).fill(testPin);
 await page.getByRole("button",{name:"Set PIN and sign in",exact:true}).click();
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 assert.equal(new URL(page.url()).hash,"");
 assert.match(await page.evaluate(()=>localStorage.getItem("evw-private-library-v1")),/^[a-f0-9]{48}$/);
 await page.reload();
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 await page.getByRole("button",{name:"New meeting",exact:false}).click();
 await page.getByPlaceholder("2027 Annual League Meeting").fill("Browser verification");
 await page.getByRole("button",{name:"+ Add item",exact:true}).click();
 await page.getByPlaceholder("Discussion topic").fill("Opening discussion");
 // A real popup with a mocked league page verifies the production URL and cross-origin handoff.
 const ballotUrl="https://east-v-west-website.vercel.app/admin/meetings/ballot-import";
 await context.route(ballotUrl,route=>route.fulfill({contentType:"text/html",body:'<button id="send">Send proposals</button>'}));
 const popupPromise=page.waitForEvent("popup");
 await page.getByRole("button",{name:"Import league ballot",exact:true}).click();
 const ballotPopup=await popupPromise;
 await ballotPopup.waitForURL(ballotUrl);
 await ballotPopup.getByRole("button",{name:"Send proposals"}).waitFor();
 await ballotPopup.evaluate(origin=>{document.querySelector("#send").onclick=()=>window.opener.postMessage({type:"evw-ballot-items",items:[{title:"Example league proposal",suggestionId:"8afe6aa7-8bbe-44ea-b86f-bbb12e7adba3",notes:"Test ballot",category:"Rules"}]},origin);},local);
 await ballotPopup.getByRole("button",{name:"Send proposals"}).click();
 await page.getByRole("heading",{name:"Upcoming ballot proposals"}).waitFor();
 await page.getByRole("button",{name:"Add 1 selected",exact:true}).click();
 assert.equal(await page.getByRole("textbox",{name:"Agenda item title"}).nth(1).inputValue(),"Example league proposal");

 await page.getByRole("button",{name:"Save meeting",exact:true}).click();
 await page.getByText("Meeting saved. Select its title in Discord",{exact:false}).waitFor();
 const {plans}=await activity({type:"libraryList"});
 assert.equal(plans.length,1);assert.equal(plans[0].title,"Browser verification");
 const loaded=await activity({type:"libraryLoad",id:plans[0].id});
 assert.equal(loaded.state.agenda[0].title,"Opening discussion");
 assert.equal(loaded.state.agenda[1].title,"Example league proposal");
 await activity({type:"openVote",question:"Proceed?",options:["Yes","No"]});
 await activity({type:"closeVote"});
 const ended=await activity({type:"end"});assert.equal(ended.recordArchived,true);
 await page.reload();
 await page.getByRole("button",{name:"Completed records",exact:false}).click();
 await page.getByRole("button",{name:/Browser verification/}).click();
 await page.getByText("Proceed?",{exact:true}).waitFor();
 // Sign out, then sign in using only the PIN, without any Discord connection.
 // An unavailable preliminary status check must never block normal PIN verification.
 await page.route("**/api/meeting-library",route=>{
   if(route.request().postDataJSON()?.type==="authStatus")return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"library_connection_failed"})});
   return route.fallback();
 });
 await page.getByRole("button",{name:"Sign out",exact:true}).click();
 await page.getByRole("heading",{name:"Commissioner sign-in"}).waitFor();
 await page.getByRole("alert").filter({hasText:"The meeting service is unavailable."}).waitFor();
 assert.equal(await page.getByRole("button",{name:"Sign in",exact:true}).isEnabled(),true);
 await page.getByPlaceholder("Enter PIN",{exact:true}).fill("111111");
 const wrongResponse=page.waitForResponse(r=>r.url().endsWith("/api/meeting-library")&&r.request().postDataJSON()?.type==="signIn");
 await page.getByRole("button",{name:"Sign in",exact:true}).click();
 const wrong=await wrongResponse;assert.equal(wrong.status(),401);assert.equal((await wrong.json()).error,"invalid_pin");
 await page.getByRole("alert").filter({hasText:"Incorrect PIN."}).waitFor();
 // Simulate browser/password-manager autofill which updates the DOM without a React input event.
 await page.evaluate(value=>{document.querySelector('input[name="pin"]').value=value;},testPin);
 assert.equal(await page.getByRole("button",{name:"Sign in",exact:true}).isEnabled(),true);
 await page.getByRole("button",{name:"Sign in",exact:true}).click();
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 await page.reload();await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 assert.match(await page.evaluate(()=>localStorage.getItem("evw-private-library-v1")),/^[a-f0-9]{48}$/);
 console.log("Chromium verified PIN setup and sign-in (including autofill and a failed status check), remembered access, shared agenda and archived vote record.");

}finally{await context?.close();await browser?.close();await new Promise(r=>server.close(r));await mf.dispose();}
