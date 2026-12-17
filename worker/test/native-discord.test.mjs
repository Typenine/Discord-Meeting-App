import {test} from "node:test";
import assert from "node:assert/strict";
import {applyAction,publicState,handleNativeDiscord,DiscordMeetingRoom,verifyProxy} from "../src/native-discord.mjs";
const host={host:true,voter:"host"},member={host:false,voter:"member"},other={host:false,voter:"other"};
function state(){return {createdAt:1,expiresAt:100000,revision:0,title:"Meeting",agenda:[],activeId:null,timer:{endsAt:null,remaining:0},vote:null,results:[],ended:false};}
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
 assert.equal(JSON.stringify(s).includes("member"),false);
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
