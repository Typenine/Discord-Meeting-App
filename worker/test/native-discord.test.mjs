import {test} from "node:test";
import assert from "node:assert/strict";
import {applyAction,publicState,handleNativeDiscord,DiscordMeetingRoom,verifyProxy} from "../src/native-discord.mjs";
const host={host:true,member:"host",team:"t5"},member={host:false,member:"member",team:"t2"},other={host:false,member:"other",team:"t1"};
function state(){return {createdAt:1,expiresAt:100000,revision:0,title:"Meeting",agenda:[],activeId:null,timer:{endsAt:null,remaining:0},vote:null,results:[],ended:false,members:{},memberSalt:"secret"};}
test("host permissions enforced and agenda timer synchronized",()=>{
 const s=state();assert.equal(applyAction(s,member,{type:"add",item:{title:"Forbidden",duration:60}}),"host_only");
 assert.equal(applyAction(s,host,{type:"add",item:{title:"Draft",duration:300}}),null);
 assert.equal(s.timer.remaining,300);assert.equal(applyAction(s,host,{type:"start"},1000),null);
 assert.equal(s.timer.endsAt,301000);applyAction(s,host,{type:"pause"},61000);assert.equal(s.timer.remaining,240);
 applyAction(s,host,{type:"start"},65000);assert.equal(s.timer.endsAt,305000);
});
test("ballots never exposed to other clients; duplicate votes rejected; close strips identities",()=>{
 const s=state();applyAction(s,host,{type:"openVote",question:"Pass?",options:["Yes","No"]});
 assert.equal(applyAction(s,member,{type:"vote",option:0}),null);
 assert.equal(applyAction(s,member,{type:"vote",option:1}),"already_voted");
 assert.equal(publicState(s,other).vote.myVote,null);assert.equal(publicState(s,member).vote.myVote,0);
 assert.equal(Object.hasOwn(publicState(s,host).vote,"ballots"),false);
 applyAction(s,other,{type:"vote",option:1});applyAction(s,host,{type:"closeVote"});
 assert.equal(s.vote,null);assert.deepEqual(s.results[0].tally,{"0":1,"1":1});
 assert.equal(JSON.stringify(s.results).includes("t2"),false);
});
test("meeting end closes vote and prevents further changes",()=>{
 const s=state();applyAction(s,host,{type:"openVote",question:"Pass?",options:["Yes","No"]});applyAction(s,member,{type:"vote",option:0});
 applyAction(s,host,{type:"end"});assert.equal(s.vote,null);assert.equal(s.ended,true);assert.equal(applyAction(s,host,{type:"start"}),"meeting_ended");
});
test("configuration fails closed",async()=>{
 const r=await handleNativeDiscord(new Request("https://example.test/api/discord-native/session",{method:"POST",body:"{}"}),{});
 assert.equal(r.status,503);assert.equal((await r.json()).error,"discord_setup_incomplete");
});
const b64=bytes=>Buffer.from(bytes).toString("base64");
async function signedFixture(){
 const pair=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
 const env={DISCORD_CLIENT_ID:"123456789012345678",DISCORD_GUILD_IDS:"123456789012345679,123456789012345680",DISCORD_PUBLIC_KEY:Buffer.from(await crypto.subtle.exportKey("raw",pair.publicKey)).toString("hex"),HOST_USER_IDS:"123456789012345681"};
 const now=Math.floor(Date.now()/1000);
 const payload={application_id:env.DISCORD_CLIENT_ID,user_id:env.HOST_USER_IDS,guild_id:"123456789012345679",channel_id:"123456789012345682",created_at:now,expires_at:now+43200};
 async function req(overrides={},tamper=false){
   const p={...payload,...overrides},bytes=Buffer.from(JSON.stringify(p)),sig=await crypto.subtle.sign("Ed25519",pair.privateKey,bytes);
   return new Request("https://example.test/api/discord-native/state",{method:"POST",headers:{"X-Signature-Ed25519":b64(sig),"X-Signature-Timestamp":String(p.created_at),"X-Discord-Proxy-Payload":b64(tamper?Buffer.from(JSON.stringify({...p,user_id:"123456789012345699"})):bytes)},body:JSON.stringify({type:"read",instanceId:"test-instance"})});
 }
 return {env,now,req};
}
test("signed proxy headers authorize only the configured app and servers",async()=>{
 const {env,now,req}=await signedFixture();
 assert.equal((await verifyProxy(await req(),env,now)).host,true);
 assert.equal((await verifyProxy(await req({user_id:"123456789012345690",is_developer:true}),env,now)).host,false);
 assert.equal((await verifyProxy(await req({guild_id:"123456789012345680"}),env,now)).guild,"123456789012345680");
 assert.equal(await verifyProxy(await req({guild_id:"123456789012345699"}),env,now),null);
 assert.equal(await verifyProxy(await req({application_id:"123456789012345699"}),env,now),null);
 assert.equal(await verifyProxy(await req({expires_at:now}),env,now),null);
 assert.equal(await verifyProxy(await req({created_at:now+300,expires_at:now+600}),env,now),null);
 assert.equal(await verifyProxy(await req({},true),env,now),null);
});
test("unsigned requests never reach the room",async()=>{
 const {env}=await signedFixture();
 const r=await handleNativeDiscord(new Request("https://example.test/api/discord-native/state",{method:"POST",body:JSON.stringify({type:"read",instanceId:"test-instance"})}),env);
 assert.equal(r.status,401);
});
test("room routing is separate between authorized servers",async()=>{
 const {env,req}=await signedFixture();const rooms=[];
 env.DISCORD_MEETING_ROOM={idFromName:name=>name,get:name=>({fetch:async()=>{rooms.push(name);return new Response("{}");}})};
 assert.equal((await handleNativeDiscord(await req(),env)).status,200);
 assert.equal((await handleNativeDiscord(await req({guild_id:"123456789012345680"}),env)).status,200);
 assert.notEqual(rooms[0],rooms[1]);
});
test("expiry alarm removes stored room data",async()=>{
 let deleted=false;const room=new DiscordMeetingRoom({storage:{deleteAll:async()=>{deleted=true;}}});await room.alarm();assert.equal(deleted,true);
});

test("two representatives share one team vote, team changes locked",()=>{
 const s=state(),a={member:"a",host:false},b={member:"b",host:false},c={member:"c",host:false};
 assert.equal(applyAction(s,a,{type:"selectTeam",teamId:"t2"},1000),null);
 assert.equal(applyAction(s,b,{type:"selectTeam",teamId:"t2"},1000),null);
 assert.equal(applyAction(s,c,{type:"selectTeam",teamId:"t2"},1000),"team_full");
 assert.equal(applyAction(s,a,{type:"selectTeam",teamId:"t1"},1000),"team_locked");
 assert.equal(publicState(s,a,1000).attendance.find(t=>t.teamId==="t2").representatives,2);
 assert.equal(publicState(s,a,100000).attendance.find(t=>t.teamId==="t2").representatives,0);
 assert.equal(Object.hasOwn(publicState(s,a),"members"),false);
 assert.equal(Object.hasOwn(publicState(s,a),"memberSalt"),false);
 applyAction(s,host,{type:"openVote",question:"Motion?",options:["Yes","No"]});
 assert.equal(applyAction(s,c,{type:"vote",option:0}),"select_team_first");
 assert.equal(applyAction(s,a,{type:"vote",option:0}),null);
 assert.equal(applyAction(s,b,{type:"vote",option:1}),"already_voted");
 assert.equal(publicState(s,b).vote.myVote,0);
 assert.equal(applyAction(s,b,{type:"resetTeamVote",teamId:"t2"}),"host_only");
 assert.equal(applyAction(s,host,{type:"resetTeamVote",teamId:"t2"}),null);
 assert.equal(applyAction(s,b,{type:"vote",option:1}),null);
 assert.equal(applyAction(s,host,{type:"releaseTeam",teamId:"t2"}),"cannot_release_team");
 applyAction(s,host,{type:"closeVote"});
 assert.equal(s.results[0].total,1);
 assert.equal(JSON.stringify(s.results).includes("t2"),false);
 applyAction(s,host,{type:"end"});
 assert.deepEqual(s.members,{});assert.equal(s.memberSalt,undefined);
});
test("meeting studio imports preserve suggestion ID and prepared question",()=>{
 const s=state(),id="01234567-89ab-cdef-0123-456789abcdef";
 assert.equal(applyAction(s,host,{type:"import",title:"Annual meeting",items:[{title:"Motion",duration:300,suggestionId:id,preparedVote:{question:"Approve?",options:["Yes","No"]}}]}),null);
 assert.equal(s.title,"Annual meeting");assert.equal(s.agenda[0].suggestionId,id);
 assert.equal(s.agenda[0].preparedVote.question,"Approve?");
 assert.equal(applyAction(s,host,{type:"disposition",id:s.agenda[0].id,value:"ballot"}),null);
 assert.equal(s.agenda[0].disposition,"ballot");
});

test("direct ballot append preserves current agenda and running timer, and deduplicates proposals",()=>{
 const s=state(),proposal="01234567-89ab-cdef-0123-456789abcdef",otherProposal="12345678-89ab-cdef-0123-456789abcdef";
 applyAction(s,host,{type:"add",item:{title:"Opening remarks",duration:300}});
 const activeId=s.activeId;
 applyAction(s,host,{type:"start"},1000);
 const timer={...s.timer};
 const items=[{title:"Motion A",suggestionId:proposal,duration:600,onBallot:true},{title:"Motion A",suggestionId:proposal,duration:600,onBallot:true},{title:"Motion B",suggestionId:otherProposal,duration:600,onBallot:true}];
 assert.equal(applyAction(s,member,{type:"appendBallot",items}),"host_only");
 assert.equal(applyAction(s,host,{type:"appendBallot",items}),null);
 assert.equal(s.agenda.length,3);
 assert.equal(s.activeId,activeId);
 assert.deepEqual(s.timer,timer);
 assert.equal(applyAction(s,host,{type:"appendBallot",items}),null);
 assert.equal(s.agenda.length,3);
 assert.equal(s.agenda[1].suggestionId,proposal);
});
test("direct ballot import requires verified host before external request",async()=>{
 const {env,req}=await signedFixture();
 const signed=await req({user_id:"123456789012345690"});
 const request=new Request(signed.url,{method:"POST",headers:signed.headers,body:JSON.stringify({type:"importUpcomingBallot",instanceId:"test-instance"})});
 assert.equal((await handleNativeDiscord(request,env)).status,403);
 const valid=await req();
 const internal=new Request(valid.url,{method:"POST",headers:valid.headers,body:JSON.stringify({type:"appendBallot",instanceId:"test-instance",items:[]})});
 assert.equal((await handleNativeDiscord(internal,env)).status,400);
});

test("team representatives can change or withdraw the shared vote until close",()=>{
 const s=state(),a={host:false,member:"a",team:"t2"},b={host:false,member:"b",team:"t2"};
 applyAction(s,host,{type:"openVote",question:"Motion?",options:["Yes","No","Abstain"]});
 const voteId=s.vote.id;
 assert.equal(applyAction(s,a,{type:"setVote",voteId,option:0}),null);
 assert.equal(publicState(s,b).vote.myVote,0);
 assert.equal(applyAction(s,b,{type:"setVote",voteId,option:1}),null);
 assert.equal(publicState(s,a).vote.myVote,1);
 assert.equal(publicState(s,a).vote.total,1);
 assert.deepEqual(publicState(s,a).vote.tally,{"0":0,"1":1,"2":0});
 assert.equal(applyAction(s,a,{type:"setVote",voteId,option:null}),null);
 assert.equal(publicState(s,b).vote.myVote,null);
 assert.equal(publicState(s,a).vote.total,0);
 assert.equal(applyAction(s,b,{type:"setVote",voteId,option:2}),null);
 assert.equal(applyAction(s,{host:false},{type:"setVote",voteId,option:1}),"select_team_first");
 assert.equal(applyAction(s,a,{type:"setVote",voteId,option:10}),"invalid_vote");
 applyAction(s,host,{type:"closeVote"});
 assert.equal(s.results[0].total,1);
 assert.deepEqual(s.results[0].tally,{"0":0,"1":0,"2":1});
 assert.equal(applyAction(s,b,{type:"setVote",voteId,option:null}),"vote_closed");
 applyAction(s,host,{type:"openVote",question:"Next?",options:["Yes","No"]});
 assert.equal(applyAction(s,b,{type:"setVote",voteId,option:1}),"vote_closed");
 assert.equal(publicState(s,b).vote.total,0);
});
test("editable voting supports an open poll created before upgrade",()=>{
 const s=state();s.vote={question:"Legacy?",options:["Yes","No"],ballots:{t2:0}};
 assert.equal(applyAction(s,member,{type:"setVote",voteId:null,option:null}),null);
 assert.equal(publicState(s,member).vote.total,0);
});

test("ballot bridge reaches stable website origin and preserves verified host headers", async()=>{
 const {env,req}=await signedFixture();
 const signed=await req();
 const makeRequest=()=>new Request(signed.url,{method:"POST",headers:signed.headers,body:JSON.stringify({type:"importUpcomingBallot",instanceId:"test-instance"})});
 let action;
 env.DISCORD_MEETING_ROOM={idFromName:name=>name,get:()=>({fetch:async(_url,init)=>{action=JSON.parse(init.body).action;return new Response(JSON.stringify({importedCount:1}));}})};
 const original=globalThis.fetch;
 try{
   globalThis.fetch=async(url,init)=>{
     assert.equal(url,"https://east-v-west-website.vercel.app/api/admin/meetings/ballot");
     assert.equal(init.headers.get("X-Discord-Proxy-Payload"),signed.headers.get("X-Discord-Proxy-Payload"));
     assert.equal(init.headers.get("X-Signature-Ed25519"),signed.headers.get("X-Signature-Ed25519"));
     assert.equal(init.redirect,"manual");
     return Response.json({items:[{title:"Proposal",suggestionId:"01234567-89ab-cdef-0123-456789abcdef"}]});
   };
   assert.equal((await handleNativeDiscord(makeRequest(),env)).status,200);
   assert.equal(action.type,"appendBallot");assert.equal(action.items.length,1);
   for(const [status,error] of [[403,"ballot_auth_failed"],[302,"ballot_redirected"],[404,"ballot_endpoint_missing"],[503,"ballot_website_error"]]){
     globalThis.fetch=async()=>new Response(null,{status});
     const result=await handleNativeDiscord(makeRequest(),env);
     assert.equal((await result.json()).error,error);
   }
 }finally{globalThis.fetch=original;}
});

import {handleLibraryStorage,handleLibraryWeb,cleanPlan} from "../src/meeting-library.mjs";
function memoryLibrary(){
 const values=new Map();
 const tx={get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),delete:async k=>values.delete(k)};
 return {values,storage:{transaction:async fn=>fn(tx)}};
}
test("private library pairing is single use and plans are shared with host, revocable and revision checked",async()=>{
 const {storage,values}=memoryLibrary(),call=body=>handleLibraryStorage(storage,body);
 const plan={title:"Annual meeting",date:"2027-02-01",items:[{title:"Opening",duration:300},{title:"Motion",duration:600,preparedVote:{question:"Approve?",options:["Yes","No"]}}]};
 assert.equal((await call({action:{type:"list"}})).status,401);
 assert.equal((await call({action:{type:"createPair"}})).status,403);
 const pair=await (await call({host:true,action:{type:"createPair"}})).json();
 const session=await (await call({action:{type:"pair",code:pair.code}})).json();
 assert.equal((await call({action:{type:"pair",code:pair.code}})).status,403);
 assert.equal(JSON.stringify([...values]).includes(pair.code),false);
 assert.equal(JSON.stringify([...values]).includes(session.token),false);
 const saved=await (await call({token:session.token,action:{type:"save",plan}})).json();
 assert.equal(saved.plan.revision,1);
 const list=await (await call({host:true,action:{type:"list"}})).json();
 assert.equal(list.plans[0].itemCount,2);assert.equal(list.plans[0].duration,900);
 assert.equal(Object.hasOwn(list.plans[0],"items"),false);
 const got=await (await call({host:true,action:{type:"get",id:saved.plan.id}})).json();
 assert.equal(got.plan.items[1].preparedVote.question,"Approve?");
 assert.equal((await call({token:session.token,action:{type:"save",plan:{...saved.plan,revision:0}}})).status,409);
 assert.equal((await call({token:session.token,action:{type:"archive",id:crypto.randomUUID(),record:{}}})).status,403);
 await call({host:true,action:{type:"revoke"}});
 assert.equal((await call({token:session.token,action:{type:"list"}})).status,401);
});
test("record archive stores aggregate results only, preserves test marker and is idempotent",async()=>{
 const {storage}=memoryLibrary();const id=crypto.randomUUID();const action={type:"archive",id,record:{title:"Test",agenda:[{title:"Motion",duration:300}],results:[{question:"Motion?",options:["Yes","No"],tally:{0:1,1:0},ballots:{t2:0}}],members:{secret:"name"}}};
 assert.equal((await handleLibraryStorage(storage,{host:true,source:"test",action})).status,200);
 assert.equal((await handleLibraryStorage(storage,{host:true,source:"test",action})).status,200);
 const {record}=await (await handleLibraryStorage(storage,{host:true,action:{type:"getRecord",id}})).json();
 assert.equal(record.source,"test");assert.equal(record.results[0].total,1);assert.equal(Object.hasOwn(record.results[0],"ballots"),false);assert.equal(Object.hasOwn(record,"members"),false);
 const {records}=await (await handleLibraryStorage(storage,{host:true,action:{type:"list"}})).json();assert.equal(records.length,1);
});
test("loading saved plans retains attendance, resets initial timer, and cannot overwrite started meeting",()=>{
 const s=state(),plan={id:crypto.randomUUID(),title:"Annual",items:cleanPlan({title:"Annual",items:[{title:"First",duration:600,preparedVote:{question:"Proceed?",options:["Yes","No"]}}]}).items};
 const a={host:false,member:"a"};applyAction(s,a,{type:"selectTeam",teamId:"t2"});
 assert.equal(applyAction(s,member,{type:"loadPlan",plan}),"host_only");
 assert.equal(applyAction(s,host,{type:"loadPlan",plan}),null);assert.equal(s.title,"Annual");assert.equal(s.timer.remaining,600);assert.equal(s.planId,plan.id);assert.equal(s.members.a.team,"t2");assert.equal(s.agenda[0].preparedVote.question,"Proceed?");
 applyAction(s,host,{type:"start"},1000);applyAction(s,host,{type:"pause"},2000);
 assert.equal(applyAction(s,host,{type:"loadPlan",plan}),"meeting_already_started");
});
test("browser library rejects untrusted origins and cannot inject host access",async()=>{
 const {storage}=memoryLibrary();const env={DISCORD_MEETING_ROOM:{idFromName:n=>n,get:()=>({fetch:async(_url,init)=>handleLibraryStorage(storage,JSON.parse(init.body))})}};
 const make=(origin,body)=>new Request("https://worker.test/api/meeting-library",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});
 assert.equal((await handleLibraryWeb(make("https://other.test",{type:"list"}),env)).status,403);
 assert.equal((await handleLibraryWeb(make("https://discord-meeting-app.vercel.app",{type:"list",host:true}),env)).status,401);
 assert.equal((await handleLibraryWeb(make("https://discord-meeting-app.vercel.app",{type:"createPair"}),env)).status,400);
});
test("signed ordinary participants cannot list or load the private library",async()=>{
 const {env,req}=await signedFixture();const signed=await req({user_id:"123456789012345690"});
 for(const type of ["libraryList","libraryPair","libraryLoad","librarySave","libraryArchive","libraryRevoke","libraryConnections","libraryApprove","libraryReject"]){
  const request=new Request(signed.url,{method:"POST",headers:signed.headers,body:JSON.stringify({type,instanceId:"test-instance"})});
  assert.equal((await handleNativeDiscord(request,env)).status,403);
 }
});

test("paired browser remains authorized after a year, including legacy sessions; pairing codes still expire",async()=>{
 const {storage,values}=memoryLibrary();const call=body=>handleLibraryStorage(storage,body);
 const original=Date.now,now=original();
 try{
  Date.now=()=>now;
  const first=await (await call({host:true,action:{type:"createPair"}})).json();
  const {token,expiresAt}=await (await call({action:{type:"pair",code:first.code}})).json();
  assert.equal(expiresAt,null);
  // Model a session created before persistent pairing was introduced.
  const dbKey="private-meeting-library-v1";
  const db=values.get(dbKey),legacyToken=token;
  const hash=Object.keys(db.sessions)[0];db.sessions[hash]=now+30*86400000;values.set(dbKey,db);
  const second=await (await call({host:true,action:{type:"createPair"}})).json();
  const fresh=await (await call({action:{type:"pair",code:second.code}})).json();
  const unused=await (await call({host:true,action:{type:"createPair"}})).json();
  Date.now=()=>now+365*86400000;
  assert.equal((await call({token:legacyToken,action:{type:"list"}})).status,200);
  assert.equal((await call({token:fresh.token,action:{type:"list"}})).status,200);
  assert.equal((await call({action:{type:"pair",code:unused.code}})).status,403);
  await call({token:legacyToken,action:{type:"logout"}});
  assert.equal((await call({token:legacyToken,action:{type:"list"}})).status,401);
  assert.equal((await call({token:fresh.token,action:{type:"list"}})).status,200);
  await call({host:true,action:{type:"revoke"}});
  assert.equal((await call({token:fresh.token,action:{type:"list"}})).status,401);
 }finally{Date.now=original;}
});

test("browser request requires verified host approval, expires, and can be revoked",async()=>{
 const {storage}=memoryLibrary();const call=body=>handleLibraryStorage(storage,body);
 const first="a".repeat(48),second="b".repeat(48),third="c".repeat(48);
 const begin=await (await call({token:first,action:{type:"beginConnection"}})).json();assert.equal(begin.connected,false);
 assert.equal((await call({token:first,action:{type:"list"}})).status,401);
 assert.equal((await call({token:second,action:{type:"connectionStatus"}})).status,404);
 const {connections}=await (await call({host:true,action:{type:"listConnections"}})).json();
 assert.equal(connections[0].label,begin.label);assert.notEqual(connections[0].id,first);
 assert.equal((await call({token:first,action:{type:"approveConnection",id:connections[0].id}})).status,403);
 await call({host:true,action:{type:"approveConnection",id:connections[0].id}});
 assert.equal((await (await call({token:first,action:{type:"connectionStatus"}})).json()).connected,true);
 assert.equal((await call({token:first,action:{type:"list"}})).status,200);
 await call({token:second,action:{type:"beginConnection"}});
 const pending=await (await call({host:true,action:{type:"listConnections"}})).json();
 await call({host:true,action:{type:"rejectConnection",id:pending.connections[0].id}});
 assert.equal((await call({token:second,action:{type:"connectionStatus"}})).status,404);
 await call({token:third,action:{type:"beginConnection"}});
 const old=Date.now;try{const now=old();Date.now=()=>now+11*60000;assert.equal((await call({token:third,action:{type:"connectionStatus"}})).status,404);}finally{Date.now=old;}
 await call({host:true,action:{type:"revoke"}});
 assert.equal((await call({token:first,action:{type:"list"}})).status,401);
});
