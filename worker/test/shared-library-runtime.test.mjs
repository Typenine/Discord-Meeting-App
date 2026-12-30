import {test} from "node:test";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {Miniflare} from "miniflare";
import {createLibraryGateway} from "../../client/api/meeting-library.js";

const root=fileURLToPath(new URL("../../",import.meta.url));
const SITE="https://discord-meeting-app.vercel.app";
const setupToken="a".repeat(64),testPin="482631",setupDigest=createHash("sha256").update(setupToken).digest("hex");
const APP="1467595700689703012", GUILD="1199011942854049956";
const HOST="123456789012345681", MEMBER="123456789012345690", SECOND="123456789012345691";
const CHANNEL="123456789012345682";
const b64=bytes=>Buffer.from(bytes).toString("base64");

test("real Worker runtime: browser and signed Activity share plans, meetings and aggregate records", {timeout:60000}, async()=>{
 const keys=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
 const publicKey=Buffer.from(await crypto.subtle.exportKey("raw",keys.publicKey)).toString("hex");
 const mf=new Miniflare({
  modules:true, modulesRoot:root, scriptPath:resolve(root,"worker/src/index.mjs"),
  modulesRules:[{type:"ESModule",include:["**/*.mjs","**/*.js"]}],
  compatibilityDate:"2025-01-01",
  bindings:{DISCORD_CLIENT_ID:APP,DISCORD_PUBLIC_KEY:publicKey,DISCORD_GUILD_IDS:GUILD,HOST_USER_IDS:HOST,MEETING_PIN_SETUP_DIGEST:setupDigest},
  durableObjects:{DISCORD_MEETING_ROOM:{className:"DiscordMeetingRoom",useSQLite:true},MEETING_ROOM:{className:"MeetingRoom",useSQLite:true}}
 });
 try{
  const origin="https://worker.test";
  const instanceId="roundtrip-"+crypto.randomUUID();
  async function activity(action,user=HOST,path="/meeting-api/api/discord-native/state"){
   const now=Math.floor(Date.now()/1000);
   const payload=Buffer.from(JSON.stringify({application_id:APP,user_id:user,guild_id:GUILD,channel_id:CHANNEL,created_at:now,expires_at:now+3600}));
   const sig=await crypto.subtle.sign("Ed25519",keys.privateKey,payload);
   return mf.dispatchFetch(origin+path,{method:"POST",headers:{"Content-Type":"application/json","X-Signature-Ed25519":b64(sig),"X-Signature-Timestamp":String(now),"X-Discord-Proxy-Payload":b64(payload)},body:JSON.stringify({...action,instanceId})});
  }
  async function browser(action,token,site=SITE){
   return mf.dispatchFetch(origin+"/api/meeting-library",{method:"POST",headers:{Origin:site,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(action)});
  }
  async function ok(res){const body=await res.json();assert.equal(res.status,200,JSON.stringify(body));return body;}
  const pre=await mf.dispatchFetch(origin+"/api/meeting-library",{method:"OPTIONS",headers:{Origin:SITE,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization,content-type"}});
  assert.equal(pre.status,204);assert.equal(pre.headers.get("Access-Control-Allow-Origin"),SITE);
  assert.equal((await browser({type:"list"})).status,401);
  assert.equal((await browser({type:"list"},null,"https://other.test")).status,403);
  assert.equal((await activity({type:"libraryList"},MEMBER)).status,403);
  assert.equal((await ok(await activity({type:"read"},MEMBER))).waiting,true);
  const hostState=await ok(await activity({type:"read"}));assert.equal(hostState.state.isHost,true);
  const {token}=await ok(await browser({type:"setupPin",setupToken,pin:testPin}));
  assert.equal((await browser({type:"setupPin",setupToken,pin:testPin})).status,409);
  // Exercise the same-origin website gateway against the same real Worker.
  const gateway=createLibraryGateway((url,init)=>mf.dispatchFetch(origin+new URL(url).pathname,init));
  async function viaWebsite(action,credential,site=SITE,extra={}){
   const req={method:"POST",headers:{origin:site,host:new URL(SITE).host,"content-type":"application/json",...(credential?{authorization:"Bearer "+credential}:{}),...extra},body:action};
   let code=200;const headers=new Headers();let result;
   const res={setHeader:(k,v)=>headers.set(k,v),status(n){code=n;return this;},json(data){result=data;return this;}};
   await gateway(req,res);
   return new Response(JSON.stringify(result),{status:code,headers});
  }
  assert.equal((await viaWebsite({type:"list"})).status,401);
  assert.equal((await viaWebsite({type:"list"},token,"https://untrusted.test")).status,403);
  // Vercel aliases, privacy-stripped origins and same-origin fetch metadata
  // must reach PIN verification rather than being rejected at the gateway.
  const alias="https://discord-meeting-app-typenines-projects.vercel.app";
  const aliasAuth=await ok(await viaWebsite({type:"signIn",pin:testPin},null,alias,{host:new URL(alias).host}));
  await ok(await viaWebsite({type:"logout"},aliasAuth.token,alias,{host:new URL(alias).host}));
  const privateAuth=await ok(await viaWebsite({type:"signIn",pin:testPin},null,"null",{"sec-fetch-site":"same-origin"}));
  await ok(await viaWebsite({type:"logout"},privateAuth.token,"null",{"sec-fetch-site":"same-origin"}));
  assert.equal((await viaWebsite({type:"authStatus"},null,undefined,{origin:undefined})).status,200);
  assert.equal((await viaWebsite({type:"authStatus"},null,alias,{"sec-fetch-site":"same-origin"})).status,200);
  assert.equal((await viaWebsite({type:"authStatus"},null,SITE,{"sec-fetch-site":"cross-site"})).status,403);
  assert.equal((await viaWebsite({type:"authStatus"},null,"null",{"sec-fetch-site":"cross-site"})).status,403);
  assert.equal((await viaWebsite({type:"authStatus"},null,undefined,{"content-type":"text/plain"})).status,415);
  const browserAuth=await ok(await viaWebsite({type:"signIn",pin:testPin}));
  assert.equal((await viaWebsite({type:"list"},browserAuth.token)).status,200);
  const suggestionId=crypto.randomUUID();
  const initialPlan={title:"Integration verification",date:"2027-02-01",items:[{id:crypto.randomUUID(),title:"Rule proposal",duration:600,notes:"Discussion notes",category:"Rules",suggestionId,onBallot:true,preparedVote:{question:"Advance proposal?",options:["Yes","No","Abstain"]}},{id:crypto.randomUUID(),title:"Closing",duration:120}]};
  const {plan}=await ok(await viaWebsite({type:"save",plan:initialPlan},browserAuth.token));
  const updated=await ok(await viaWebsite({type:"save",plan:{...plan,title:"Revised meeting"}},browserAuth.token));
  const listing=await ok(await activity({type:"libraryList"}));
  assert.equal(listing.plans.length,1);assert.equal(listing.plans[0].title,"Revised meeting");assert.equal(listing.plans[0].duration,720);
  assert.equal(listing.plans[0].revision,2);
  assert.equal((await activity({type:"libraryLoad",id:plan.id},MEMBER)).status,403);
  assert.equal((await activity({type:"loadPlan",plan:initialPlan})).status,400);
  const loaded=await ok(await activity({type:"libraryLoad",id:plan.id}));
  assert.equal(loaded.state.title,updated.plan.title);assert.equal(loaded.state.planId,plan.id);
  assert.equal(loaded.state.timer.remaining,600);assert.equal(loaded.state.agenda[0].notes,"Discussion notes");
  assert.equal(loaded.state.agenda[0].suggestionId,suggestionId);
  assert.deepEqual(loaded.state.agenda[0].preparedVote,initialPlan.items[0].preparedVote);
  const guest=await ok(await activity({type:"read"},MEMBER,"/api/discord-native/state"));
  assert.equal(guest.state.title,loaded.state.title);assert.deepEqual(guest.state.agenda,loaded.state.agenda);
  await ok(await activity({type:"selectTeam",teamId:"t2"},MEMBER));
  await ok(await activity({type:"selectTeam",teamId:"t2"},SECOND));
  await ok(await activity({type:"start"}));await ok(await activity({type:"pause"}));
  assert.equal((await activity({type:"libraryLoad",id:plan.id})).status,409);
  const opened=await ok(await activity({type:"openVote",...loaded.state.agenda[0].preparedVote}));
  const voteId=opened.state.vote.voteId;
  await ok(await activity({type:"setVote",voteId,option:0},MEMBER));
  await ok(await activity({type:"setVote",voteId,option:1},SECOND));
  const voted=await ok(await activity({type:"read"},MEMBER));assert.equal(voted.state.vote.total,1);assert.equal(voted.state.vote.myVote,1);
  await ok(await activity({type:"setVote",voteId,option:null},MEMBER));
  await ok(await activity({type:"setVote",voteId,option:0},SECOND));
  await ok(await activity({type:"closeVote"}));
  await ok(await activity({type:"disposition",id:loaded.state.agenda[0].id,value:"ballot"}));
  const ended=await ok(await activity({type:"end"}));assert.equal(ended.recordArchived,true,ended.archiveError);
  const browserList=await ok(await browser({type:"list"},token));assert.equal(browserList.records.length,1);
  const {record}=await ok(await viaWebsite({type:"getRecord",id:browserList.records[0].id},browserAuth.token));
  assert.equal(record.source,"test");assert.equal(record.planId,plan.id);assert.equal(record.title,"Revised meeting");
  assert.equal(record.agenda[0].disposition,"ballot");assert.equal(record.results[0].total,1);assert.deepEqual(record.results[0].tally,{0:1,1:0,2:0});
  assert.equal(Object.hasOwn(record.results[0],"ballots"),false);assert.equal(Object.hasOwn(record,"members"),false);
  assert.equal(JSON.stringify(record).includes(MEMBER),false);
  await ok(await activity({type:"libraryArchive"}));
  assert.equal((await ok(await browser({type:"list"},token))).records.length,1);
  // Reverse direction: a plan created by the Activity is visible in the signed-in browser.
  const savedFromDiscord=await ok(await activity({type:"librarySave",plan:{title:"Created inside Discord",items:[{title:"Topic",duration:180}]}}));
  const fromActivity=await ok(await browser({type:"get",id:savedFromDiscord.plan.id},token));assert.equal(fromActivity.plan.title,"Created inside Discord");
  await ok(await browser({type:"logout"},token));
  await ok(await viaWebsite({type:"logout"},browserAuth.token));
  assert.equal((await browser({type:"list"},token)).status,401);
  assert.equal((await viaWebsite({type:"list"},browserAuth.token)).status,401);
 }finally{await mf.dispose();}
});
