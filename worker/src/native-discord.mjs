import {libraryCall,handleLibraryStorage} from "./meeting-library.mjs";
import {TEAMS,teamById} from "../../shared/league-teams.mjs";
// Discord proxy authentication: no bot token, OAuth flow or persistent member accounts.
// Stable production alias, independent of custom-domain DNS/redirects.
const LEAGUE_ORIGIN = "https://east-v-west-website.vercel.app";
const ROOM_TTL = 24 * 60 * 60 * 1000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const hex = bytes => Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
const unb64 = value => Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const reply = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const fail = (error,status=400)=>reply({error},status);
const snowflake = value=>typeof value==="string" && /^\d{16,22}$/.test(value);
const roomInstance = value=>typeof value==="string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const str = (value,max)=>typeof value==="string"?value.trim().slice(0,max):"";
const ids = value=>String(value||"").split(",").map(s=>s.trim()).filter(snowflake);
const allowedHosts = env=>ids(env.HOST_USER_IDS);
const allowedGuilds = env=>ids(env.DISCORD_GUILD_IDS||env.DISCORD_GUILD_ID);
function configured(env){
  return snowflake(env.DISCORD_CLIENT_ID)&&allowedGuilds(env).length>0&&allowedHosts(env).length>0&&/^[a-fA-F0-9]{64}$/.test(env.DISCORD_PUBLIC_KEY||"");
}
export async function verifyProxy(request,env,now=Math.floor(Date.now()/1000)){
  try {
    const sig=request.headers.get("X-Signature-Ed25519");
    const timestamp=request.headers.get("X-Signature-Timestamp");
    const payload=request.headers.get("X-Discord-Proxy-Payload");
    if(!sig||!timestamp||!payload||sig.length>128||payload.length>8192)return null;
    const bytes=unb64(payload),signature=unb64(sig);
    if(signature.length!==64)return null;
    const rawKey=Uint8Array.from(env.DISCORD_PUBLIC_KEY.match(/../g),v=>parseInt(v,16));
    const k=await crypto.subtle.importKey("raw",rawKey,{name:"Ed25519"},false,["verify"]);
    if(!await crypto.subtle.verify("Ed25519",k,signature,bytes))return null;
    const p=JSON.parse(dec.decode(bytes));
    if(!Number.isInteger(p.created_at)||!Number.isInteger(p.expires_at)||String(p.created_at)!==timestamp||p.created_at>now+60||p.expires_at<=now||p.expires_at<=p.created_at||p.expires_at-p.created_at>43200)return null;
    if(p.application_id!==env.DISCORD_CLIENT_ID||!snowflake(p.user_id)||!snowflake(p.guild_id)||!snowflake(p.channel_id)||!allowedGuilds(env).includes(p.guild_id))return null;
    return {user:p.user_id,guild:p.guild_id,channel:p.channel_id,host:allowedHosts(env).includes(p.user_id),expiresAt:p.expires_at*1000};
  }catch{return null;}
}
async function voteIdentity(salt,user){
  const k=await crypto.subtle.importKey("raw",enc.encode(salt),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",k,enc.encode(user)));
}
export async function handleNativeDiscord(request,env){
  const logoMatch=new URL(request.url).pathname.match(/^\/api\/discord-native\/logo\/(t\d+)$/);
  if(request.method==="GET"&&logoMatch){
    const team=teamById(logoMatch[1]);if(!team)return fail("not_found",404);
    const logoUrl=LEAGUE_ORIGIN+"/assets/teams/East%20v%20West%20Logos/"+encodeURIComponent(team.logo);
    try {const response=await fetch(logoUrl,{redirect:"error",cf:{cacheEverything:true,cacheTtl:86400}});
      if(!response.ok||!response.headers.get("Content-Type")?.startsWith("image/"))return fail("logo_unavailable",502);
      return new Response(response.body,{headers:{"Content-Type":response.headers.get("Content-Type"),"Cache-Control":"public, max-age=86400","X-Content-Type-Options":"nosniff"}});
    }catch{return fail("logo_unavailable",502);}
  }
  if(request.method!=="POST")return fail("method_not_allowed",405);
  if(!configured(env))return fail("discord_setup_incomplete",503);
  const claims=await verifyProxy(request,env);
  if(!claims)return fail("discord_proxy_required",401);
  try{
    if(new URL(request.url).pathname!=="/api/discord-native/state")return fail("not_found",404);
    const raw=await request.text();
    if(raw.length>100000)return fail("payload_too_large",413);
    let body=JSON.parse(raw);
    if(!body||typeof body!=="object"||Array.isArray(body)||!roomInstance(body.instanceId))return fail("invalid_activity");
    // Library requests are never served to ordinary Activity participants.
    if(["libraryList","libraryPair","librarySave","libraryRevoke","libraryLoad","libraryArchive","libraryConnections","libraryApprove","libraryReject"].includes(body.type)){
      if(!claims.host)return fail("host_only",403);
      const actions={libraryList:"list",libraryPair:"createPair",librarySave:"save",libraryRevoke:"revoke",libraryConnections:"listConnections",libraryApprove:"approveConnection",libraryReject:"rejectConnection"};
      if(actions[body.type])return await libraryCall(env,{host:true,action:{type:actions[body.type],plan:body.plan,id:body.id}});
      if(body.type==="libraryLoad"){
        const response=await libraryCall(env,{host:true,action:{type:"get",id:body.id}});
        if(!response.ok)return response;
        const {plan}=await response.json();
        body={type:"loadPlan",instanceId:body.instanceId,plan};
      }
    }else if(body.type==="loadPlan")return fail("unknown_action");
    // Import directly from the member-facing league ballot queue, with host-only access.
    if(body.type==="appendBallot")return fail("unknown_action",400);
    if(body.type==="importUpcomingBallot"){
      if(!claims.host)return fail("host_only",403);
      try {
        const headers=new Headers();
        for(const name of ["X-Signature-Ed25519","X-Signature-Timestamp","X-Discord-Proxy-Payload"])headers.set(name,request.headers.get(name));
        headers.set("Cache-Control","no-cache");
        const response=await fetch(LEAGUE_ORIGIN+"/api/admin/meetings/ballot",{headers,redirect:"manual",signal:AbortSignal.timeout(15000)});
        if(response.status===401||response.status===403)return fail("ballot_auth_failed",503);
        if(response.status>=300&&response.status<400)return fail("ballot_redirected",503);
        if(response.status===404)return fail("ballot_endpoint_missing",503);
        if(!response.ok)return fail("ballot_website_error",503);
        const data=await response.json();
        if(!Array.isArray(data.items))return fail("ballot_invalid_response",503);
        body={type:"appendBallot",instanceId:body.instanceId,items:data.items};
      }catch{return fail("ballot_network_error",503);}
    }
    // The instance ID selects a meeting within a cryptographically verified guild/channel.
    // It is not an authorization credential. The host must create each meeting.
    const room=hex(await crypto.subtle.digest("SHA-256",enc.encode(claims.guild+":"+claims.channel+":"+body.instanceId)));
    const stub=env.DISCORD_MEETING_ROOM.get(env.DISCORD_MEETING_ROOM.idFromName(room));
    const response=await stub.fetch("https://native.internal/state",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({claims,action:body})});
    if(response.ok&&claims.host&&(body.type==="end"||body.type==="libraryArchive")){
      const data=await response.json(),s=data.state;
      if(!s?.ended)return fail("meeting_not_ended",409);
      try{const archive=await libraryCall(env,{host:true,source:claims.guild==="1199011942854049956"?"test":"league",action:{type:"archive",id:s.recordId,record:{title:s.title,agenda:s.agenda,results:s.results,planId:s.planId}}});
      return reply({...data,recordArchived:archive.ok,archiveError:archive.ok?null:(await archive.json().catch(()=>({}))).error||"archive_failed"});}catch{return reply({...data,recordArchived:false,archiveError:"archive_failed"});}
    }
    return response;
  }catch{return fail("meeting_service_unavailable",503);}
}
function initial(now) {
  return {createdAt:now,expiresAt:now+ROOM_TTL,revision:0,recordId:crypto.randomUUID(),planId:null,started:false,title:"EvW League Meeting",agenda:[],activeId:null,timer:{endsAt:null,remaining:0},vote:null,results:[],ended:false,memberSalt:crypto.randomUUID()+crypto.randomUUID(),members:{}};
}
const duration = x => Number.isFinite(Number(x)) ? Math.min(86400,Math.max(0,Math.floor(Number(x)))) : 0;
function active(s) {return s.agenda.find(i=>i.id===s.activeId);}
function activate(s,id) {
  const item=s.agenda.find(i=>i.id===id);
  if(!item) return false;
  s.activeId=id;s.timer={endsAt:null,remaining:item.duration};return true;
}
const DISPOSITIONS=["pending","ballot","clarify","tabled","discussed"];
function cleanVote(v){
  const question=str(v?.question,300),options=Array.isArray(v?.options)?v.options.map(x=>str(x,100)):[];
  if(!question||options.length<2||options.length>10||options.some(o=>!o)||new Set(options).size!==options.length)return null;
  return {question,options};
}
function cleanItem(item) {
  const suggestionId=/^[0-9a-f-]{36}$/i.test(item?.suggestionId||"")?item.suggestionId:null;
  return {id:crypto.randomUUID(),title:str(item?.title,200),duration:duration(item?.duration),notes:str(item?.notes,4000),category:str(item?.category,100),onBallot:!!item?.onBallot,suggestionId,disposition:DISPOSITIONS.includes(item?.disposition)?item.disposition:"pending",preparedVote:cleanVote(item?.preparedVote)};
}
const ACTIVE_MS=90000;
function attendance(s,now){
  return TEAMS.map(t=>({teamId:t.id,representatives:Object.values(s.members||{}).filter(m=>m.team===t.id&&m.seenAt>now-ACTIVE_MS).length,claimed:Object.values(s.members||{}).filter(m=>m.team===t.id).length,voted:!!s.vote&&Object.hasOwn(s.vote.ballots,t.id)}));
}
function aggregate(vote) {
  const tally=Object.fromEntries(vote.options.map((o,i)=>[i,0]));
  for(const option of Object.values(vote.ballots)) if(Object.hasOwn(tally,option)) tally[option]++;
  return {question:vote.question,options:vote.options,tally,total:Object.keys(vote.ballots).length,agendaId:vote.agendaId??null};
}
function closeVote(s) {
  if(s.vote) {s.results.push(aggregate(s.vote));s.vote=null;}
}
export function publicState(s,claims,now=Date.now()) {
  const {vote,members,memberSalt,...rest}=s;
  return {...rest,serverNow:now,isHost:claims.host,myTeam:claims.team??null,isTestServer:!!claims.isTestServer,attendance:attendance(s,now),vote:vote?{...aggregate(vote),voteId:vote.id??null,myVote:vote.ballots[claims.team]??null}:null};
}
// A pure reducer. Only per-room pseudonyms for an open vote are stored. Closing a vote
// discards all individual ballots. No attendance history or names are recorded.
export function applyAction(s,claims,a,now=Date.now()) {
  if(a.type==="read") return null;
  if(a.type==="libraryArchive")return claims.host&&s.ended?null:"meeting_not_ended";
  if(s.ended) return "meeting_ended";
  if(a.type==="selectTeam") {
    if(!claims.member||!teamById(a.teamId))return "invalid_team";
    s.members??={};
    if(s.members[claims.member]?.team===a.teamId)return null;
    if(s.members[claims.member])return "team_locked";
    if(Object.values(s.members).filter(m=>m.team===a.teamId).length>=teamById(a.teamId).capacity)return "team_full";
    s.members[claims.member]={team:a.teamId,seenAt:now};claims.team=a.teamId;
  } else if(a.type==="setVote") {
    if(!claims.team||!teamById(claims.team))return "select_team_first";
    if(!s.vote||a.voteId!==(s.vote.id??null))return "vote_closed";
    if(a.option===null){delete s.vote.ballots[claims.team];}
    else {if(!Number.isInteger(a.option)||a.option<0||a.option>=s.vote.options.length)return "invalid_vote";s.vote.ballots[claims.team]=a.option;}
  } else if(a.type==="vote") {
    if(!claims.team||!teamById(claims.team))return "select_team_first";
    if(!s.vote || !Number.isInteger(a.option) || a.option<0 || a.option>=s.vote.options.length) return "invalid_vote";
    if(Object.hasOwn(s.vote.ballots,claims.team)) return "already_voted";
    s.vote.ballots[claims.team]=a.option;
  } else {
    if(!claims.host) return "host_only";
    switch(a.type) {
      case "releaseTeam": {if(!teamById(a.teamId)||s.vote)return "cannot_release_team";for(const [key,m] of Object.entries(s.members||{}))if(m.team===a.teamId)delete s.members[key];if(claims.team===a.teamId)claims.team=null;break;}
      case "resetTeamVote": {if(!s.vote||!teamById(a.teamId))return "invalid_vote";delete s.vote.ballots[a.teamId];break;}
      case "disposition": {const item=s.agenda.find(i=>i.id===a.id);if(!item||!DISPOSITIONS.includes(a.value))return "invalid_item";item.disposition=a.value;break;}
      case "title": {const title=str(a.title,200);if(!title)return "invalid_title";s.title=title;break;}
      case "add": {const item=cleanItem(a.item);if(!item.title || s.agenda.length>=100)return "invalid_item";s.agenda.push(item);if(!s.activeId)activate(s,item.id);break;}
      case "edit": {const item=s.agenda.find(i=>i.id===a.id),edit=cleanItem(a.item);if(!item||!edit.title)return "invalid_item";Object.assign(item,{...edit,id:item.id});if(item.id===s.activeId && s.timer.endsAt===null)s.timer.remaining=item.duration;break;}
      case "delete": {if(!s.agenda.some(i=>i.id===a.id))return "invalid_item";s.agenda=s.agenda.filter(i=>i.id!==a.id);if(s.activeId===a.id){s.activeId=null;s.timer={endsAt:null,remaining:0};if(s.agenda.length)activate(s,s.agenda[0].id);}break;}
      case "move": {const i=s.agenda.findIndex(x=>x.id===a.id),j=i+a.delta;if(i<0||![-1,1].includes(a.delta)||j<0||j>=s.agenda.length)return "invalid_move";[s.agenda[i],s.agenda[j]]=[s.agenda[j],s.agenda[i]];break;}
      case "loadPlan": {if(s.started||s.vote||s.results.length||s.timer.endsAt!==null||!a.plan||!Array.isArray(a.plan.items)||a.plan.items.length>100)return "meeting_already_started";const items=a.plan.items.map(cleanItem);if(items.some(i=>!i.title))return "invalid_item";s.title=str(a.plan.title,200);s.planId=a.plan.id;s.agenda=items;s.activeId=null;s.timer={endsAt:null,remaining:0};if(items.length)activate(s,items[0].id);break;}
      case "import": {if(!Array.isArray(a.items)||a.items.length>100||s.vote||s.results.length||s.timer.endsAt!==null)return "invalid_import";const items=a.items.map(cleanItem);if(items.some(i=>!i.title))return "invalid_item";s.agenda=items;s.planId=null;s.activeId=null;s.timer={endsAt:null,remaining:0};if(items.length)activate(s,items[0].id);if(str(a.title,200))s.title=str(a.title,200);break;}
      case "appendBallot": {
        if(!Array.isArray(a.items))return "invalid_import";
        const seen=new Set(s.agenda.map(i=>i.suggestionId).filter(Boolean));
        const items=[];
        for(const entry of a.items){
          const item=cleanItem(entry);
          if(!item.title||!item.suggestionId)return "invalid_import";
          if(seen.has(item.suggestionId))continue;
          seen.add(item.suggestionId);items.push(item);
        }
        if(s.agenda.length+items.length>100)return "agenda_limit";
        s.agenda.push(...items);
        if(!s.activeId&&items.length)activate(s,items[0].id);
        break;
      }
      case "activate": if(!activate(s,a.id))return "invalid_item";break;
      case "next": {const i=s.agenda.findIndex(x=>x.id===s.activeId);if(i+1>=s.agenda.length)return "last_item";activate(s,s.agenda[i+1].id);break;}
      case "previous": {const i=s.agenda.findIndex(x=>x.id===s.activeId);if(i<=0)return "first_item";activate(s,s.agenda[i-1].id);break;}
      case "start": if(s.timer.endsAt===null && s.timer.remaining>0){s.timer.endsAt=now+s.timer.remaining*1000;s.started=true;}break;
      case "pause": if(s.timer.endsAt!==null){s.timer.remaining=Math.max(0,Math.ceil((s.timer.endsAt-now)/1000));s.timer.endsAt=null;}break;
      case "reset": s.timer={endsAt:null,remaining:active(s)?.duration||0};break;
      case "extend": if(s.timer.endsAt!==null)s.timer.endsAt+=60000;else s.timer.remaining+=60;break;
      case "openVote": {const v=cleanVote(a);if(s.vote||s.results.length>=100||!v)return "invalid_poll";s.started=true;s.vote={...v,id:crypto.randomUUID(),ballots:{},agendaId:s.activeId};break;}
      case "closeVote":closeVote(s);break;
      case "end":closeVote(s);s.members={};delete s.memberSalt;claims.team=null;s.timer={endsAt:null,remaining:0};s.ended=true;break;
      default:return "unknown_action";
    }
  }
  s.revision++;return null;
}
export class DiscordMeetingRoom {
  constructor(state) {this.state=state;}
  async fetch(request) {
    if(new URL(request.url).pathname==="/library")return handleLibraryStorage(this.state.storage,await request.json());
    const {claims,action}=await request.json();
    // Transaction prevents concurrent vote updates from overwriting one another.
    const outcome=await this.state.storage.transaction(async tx=>{
      const now=Date.now();
      let s=await tx.get("meeting");
      if(s&&s.expiresAt<=now){await tx.delete("meeting");return {error:"meeting_expired",status:410};}
      if(!s){
        if(!claims.host)return {waiting:true,serverNow:now,isHost:false};
        s=initial(now);await tx.put("meeting",s);
      }
      // One pseudonym per meeting, never persist the raw Discord user ID.
      let dirty=false;
      if(!s.recordId){s.recordId=crypto.randomUUID();dirty=true;}
      if(s.started===undefined){s.started=!!(s.vote||s.results.length||s.timer.endsAt!==null||(active(s)&&s.timer.remaining!==active(s).duration));dirty=true;}
      if(!s.ended&&!s.memberSalt){s.memberSalt=crypto.randomUUID()+crypto.randomUUID();s.members={};dirty=true;}
      // Legacy polls used per-person ballot keys; do not mix with team votes.
      if(s.vote&&s.vote.salt){closeVote(s);dirty=true;}
      const member=s.memberSalt?await voteIdentity(s.memberSalt,claims.user):null;
      const entry=member?s.members?.[member]:null;
      const actor={host:claims.host,member,team:entry?.team??null,isTestServer:claims.guild==="1199011942854049956"};
      if(entry&&now-entry.seenAt>=30000){entry.seenAt=now;dirty=true;}
      const priorCount=s.agenda.length;
      const error=applyAction(s,actor,action,now);
      if(error)return {error,status:error==="host_only"?403:409};
      if(action.type!=="read"||dirty)await tx.put("meeting",s);
      return {state:publicState(s,actor,now),expiresAt:s.expiresAt,proxyExpiresAt:claims.expiresAt,...(action.type==='appendBallot'?{importedCount:s.agenda.length-priorCount}:{})};
    });
    if(outcome.error)return fail(outcome.error,outcome.status);
    if(outcome.expiresAt && await this.state.storage.getAlarm() !== outcome.expiresAt) await this.state.storage.setAlarm(outcome.expiresAt);
    return reply(outcome);
  }
  async alarm(){await this.state.storage.deleteAll();}
}
