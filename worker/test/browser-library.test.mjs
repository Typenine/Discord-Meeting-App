import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {resolve,extname} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {Miniflare} from "miniflare";
import {createLibraryGateway} from "../../client/api/meeting-library.js";
const root=fileURLToPath(new URL("../../",import.meta.url));
const SITE="https://discord-meeting-app.vercel.app";
const APP="1467595700689703012",GUILD="1199011942854049956",HOST="123456789012345681",CHANNEL="123456789012345682";
const keys=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const mf=new Miniflare({modules:true,modulesRoot:root,scriptPath:resolve(root,"worker/src/index.mjs"),modulesRules:[{type:"ESModule",include:["**/*.mjs","**/*.js"]}],compatibilityDate:"2025-01-01",bindings:{DISCORD_CLIENT_ID:APP,DISCORD_PUBLIC_KEY:Buffer.from(await crypto.subtle.exportKey("raw",keys.publicKey)).toString("hex"),DISCORD_GUILD_IDS:GUILD,HOST_USER_IDS:HOST},durableObjects:{DISCORD_MEETING_ROOM:{className:"DiscordMeetingRoom",useSQLite:true},MEETING_ROOM:{className:"MeetingRoom",useSQLite:true}}});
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
 const pair=await activity({type:"libraryPair"});
 await page.goto(local+"/#connect="+pair.code);
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 assert.equal(new URL(page.url()).hash,"");
 assert.match(await page.evaluate(()=>localStorage.getItem("evw-private-library-v1")),/^[a-f0-9]{48}$/);
 await page.reload();
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 await page.getByRole("button",{name:"New meeting",exact:false}).click();
 await page.getByPlaceholder("2027 Annual League Meeting").fill("Browser verification");
 await page.getByRole("button",{name:"+ Add item",exact:true}).click();
 await page.getByPlaceholder("Discussion topic").fill("Opening discussion");
 await page.getByRole("button",{name:"Save meeting",exact:true}).click();
 await page.getByText("Meeting saved. Select its title in Discord",{exact:false}).waitFor();
 const {plans}=await activity({type:"libraryList"});
 assert.equal(plans.length,1);assert.equal(plans[0].title,"Browser verification");
 const loaded=await activity({type:"libraryLoad",id:plans[0].id});
 assert.equal(loaded.state.agenda[0].title,"Opening discussion");
 await activity({type:"openVote",question:"Proceed?",options:["Yes","No"]});
 await activity({type:"closeVote"});
 const ended=await activity({type:"end"});assert.equal(ended.recordArchived,true);
 await page.reload();
 await page.getByRole("button",{name:"Completed records",exact:false}).click();
 await page.getByRole("button",{name:/Browser verification/}).click();
 await page.getByText("Proceed?",{exact:true}).waitFor();
 // Verify normal navigation retains access, and revocation removes it.
 await activity({type:"libraryRevoke"});await page.reload();
 await page.getByRole("heading",{name:"Connect your browser"}).waitFor();
 assert.equal(await page.locator('input[type="password"]').count(),0);
 await page.getByRole("button",{name:"Request browser access"}).click();
 await page.getByText("Waiting for approval. This page will connect automatically.").waitFor();
 const requestLabel=await page.locator(".ms-connection-label").textContent();
 const {connections}=await activity({type:"libraryConnections"});
 assert.equal(connections.length,1);assert.equal(connections[0].label,requestLabel);
 assert.equal(await page.evaluate(()=>localStorage.getItem("evw-private-library-v1")),null);
 await activity({type:"libraryApprove",id:connections[0].id});
 await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 await page.reload();await page.getByRole("button",{name:"New meeting",exact:false}).waitFor();
 assert.match(await page.evaluate(()=>localStorage.getItem("evw-private-library-v1")),/^[a-f0-9]{48}$/);
 await activity({type:"libraryRevoke"});await page.reload();
 await page.getByRole("button",{name:"Request browser access"}).waitFor();
 console.log("Chromium verified automatic link, direct browser request and signed Discord approval without code entry, persistent access, meeting creation, signed Activity load, record retrieval and revocation.");
}finally{await context?.close();await browser?.close();await new Promise(r=>server.close(r));await mf.dispose();}
