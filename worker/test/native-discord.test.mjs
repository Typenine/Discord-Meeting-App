import {test} from "node:test";
import assert from "node:assert/strict";
import {applyAction,publicState,handleNativeDiscord,DiscordMeetingRoom} from "../src/native-discord.mjs";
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
test("invalid tokens never reach the room",async()=>{
 const env={DISCORD_CLIENT_ID:"123456789012345678",DISCORD_GUILD_ID:"123456789012345679",DISCORD_MEMBER_ROLE_ID:"123456789012345680",DISCORD_CLIENT_SECRET:"test-secret",DISCORD_BOT_TOKEN:"test-bot",HOST_USER_IDS:"123456789012345681"};
 const r=await handleNativeDiscord(new Request("https://example.test/api/discord-native/state",{method:"POST",headers:{Authorization:"Bearer invalid.token"},body:JSON.stringify({type:"read"})}),env);
 assert.equal(r.status,401);
});
test("expiry alarm removes stored room data",async()=>{
 let deleted=false;const room=new DiscordMeetingRoom({storage:{deleteAll:async()=>{deleted=true;}}});await room.alarm();assert.equal(deleted,true);
});
