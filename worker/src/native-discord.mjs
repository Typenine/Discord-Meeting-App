// Private Discord Activity path. No durable Discord account IDs or OAuth tokens.
const API = "https://discord.com/api/v10";
const TTL = 30 * 60 * 1000;
const ROOM_TTL = 24 * 60 * 60 * 1000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=")), c => c.charCodeAt(0));
const reply = (data, status = 200) => new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json", "Cache-Control":"no-store"}});
const fail = (error, status = 400) => reply({error}, status);
const snowflake = value => typeof value === "string" && /^\d{16,22}$/.test(value);
const roomInstance = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const str = (value, max) => typeof value === "string" ? value.trim().slice(0,max) : "";
const allowedHosts = env => String(env.HOST_USER_IDS || "").split(",").map(s=>s.trim()).filter(snowflake);
async function key(env) {
  return crypto.subtle.importKey("raw", enc.encode("evw-native-v1:" + env.DISCORD_CLIENT_SECRET), {name:"HMAC", hash:"SHA-256"}, false, ["sign","verify"]);
}
async function mac(k, value) {return b64(await crypto.subtle.sign("HMAC",k,enc.encode(value)));}
async function readClaims(request, env) {
  const token = request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/)?.[1];
  if (!token || token.length > 2048) return null;
  try {
    const [payload, sig] = token.split(".");
    if (!await crypto.subtle.verify("HMAC",await key(env),unb64(sig),enc.encode("session:"+payload))) return null;
    const claims = JSON.parse(dec.decode(unb64(payload)));
    if (!/^[A-Za-z0-9_-]{43}$/.test(claims.room) || !/^[A-Za-z0-9_-]{43}$/.test(claims.voter) || typeof claims.host !== "boolean" || !Number.isFinite(claims.exp) || claims.exp <= Date.now()) return null;
    return claims;
  } catch {return null;}
}
async function discordGet(path, token, kind) {
  const res = await fetch(API+path,{headers:{Authorization:kind+" "+token, "Cache-Control":"no-store"}});
  if (!res.ok) return null;
  return res.json();
}
const allowedGuilds = env => String(env.DISCORD_GUILD_IDS || env.DISCORD_GUILD_ID || "").split(",").map(s=>s.trim()).filter(snowflake);
function configured(env) {
  return snowflake(env.DISCORD_CLIENT_ID) && allowedGuilds(env).length > 0 && (!env.DISCORD_MEMBER_ROLE_ID || snowflake(env.DISCORD_MEMBER_ROLE_ID)) &&
    !!env.DISCORD_CLIENT_SECRET && !!env.DISCORD_BOT_TOKEN && allowedHosts(env).length > 0;
}
async function authorize(body, env) {
  if (!roomInstance(body.instanceId)) return fail("invalid_activity");
  let access = null;
  if (typeof body.code === "string" && body.code.length <= 2048) {
    const res = await fetch("https://discord.com/api/oauth2/token",{
      method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({client_id:env.DISCORD_CLIENT_ID,client_secret:env.DISCORD_CLIENT_SECRET,grant_type:"authorization_code",code:body.code})
    });
    if (!res.ok) return fail("discord_authorization_failed",401);
    const data = await res.json();
    access = data.access_token;
  } else if (typeof body.accessToken === "string" && body.accessToken.length <= 2048) {
    access = body.accessToken;
  }
  if (!access) return fail("discord_authorization_required",401);
  // Validate the issuing application and identity using Discord, not the browser.
  const auth = await discordGet("/oauth2/@me",access,"Bearer");
  const user = auth?.user?.id;
  if (auth?.application?.id !== env.DISCORD_CLIENT_ID || !snowflake(user) || !auth.scopes?.includes("identify")) return fail("discord_authorization_failed",401);
  const instance = await discordGet("/applications/"+env.DISCORD_CLIENT_ID+"/activity-instances/"+encodeURIComponent(body.instanceId),env.DISCORD_BOT_TOKEN,"Bot");
  if (instance?.application_id !== env.DISCORD_CLIENT_ID || instance?.instance_id !== body.instanceId || !allowedGuilds(env).includes(instance?.location?.guild_id) || !instance.users?.includes(user)) return fail("join_evw_activity_first",403);
  // A verified active instance proves the participant is in an allowed server.
  // Optional role gating remains available for the production guild if needed.
  if (env.DISCORD_MEMBER_ROLE_ID && instance.location.guild_id === env.DISCORD_GUILD_ID) {
    const member = await discordGet("/guilds/"+instance.location.guild_id+"/members/"+user,env.DISCORD_BOT_TOKEN,"Bot");
    if (!member?.roles?.includes(env.DISCORD_MEMBER_ROLE_ID)) return fail("league_members_only",403);
  }
  const k = await key(env);
  const room = await mac(k,"room:"+instance.location.guild_id+":"+body.instanceId);
  const voter = await mac(k,"voter:"+room+":"+user);
  const claims = {room,voter,host:allowedHosts(env).includes(user),exp:Date.now()+TTL};
  const payload = b64(enc.encode(JSON.stringify(claims)));
  const sessionToken = payload+"."+await mac(k,"session:"+payload);
  // Discord requires the access token for its SDK handshake. Only browser memory retains it.
  return reply({accessToken:access,sessionToken,expiresAt:claims.exp,isHost:claims.host});
}
export async function handleNativeDiscord(request, env) {
  if (request.method !== "POST") return fail("method_not_allowed",405);
  if (!configured(env)) return fail("discord_setup_incomplete",503);
  try {
    const path = new URL(request.url).pathname;
    const raw = await request.text();
    if (raw.length > 100000) return fail("payload_too_large",413);
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("invalid_request");
    if (path === "/api/discord-native/session") return await authorize(body,env);
    if (path !== "/api/discord-native/state") return fail("not_found",404);
    const claims = await readClaims(request,env);
    if (!claims) return fail("session_expired",401);
    // Private Durable Object namespace; this internal endpoint is never forwarded by the standalone router.
    const stub = env.DISCORD_MEETING_ROOM.get(env.DISCORD_MEETING_ROOM.idFromName(claims.room));
    return await stub.fetch("https://native.internal/state",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({claims,action:body})});
  } catch {return fail("meeting_service_unavailable",503);}
}
function initial(now) {
  return {createdAt:now,expiresAt:now+ROOM_TTL,revision:0,title:"EvW League Meeting",agenda:[],activeId:null,timer:{endsAt:null,remaining:0},vote:null,results:[],ended:false};
}
const duration = x => Number.isFinite(Number(x)) ? Math.min(86400,Math.max(0,Math.floor(Number(x)))) : 0;
function active(s) {return s.agenda.find(i=>i.id===s.activeId);}
function activate(s,id) {
  const item=s.agenda.find(i=>i.id===id);
  if(!item) return false;
  s.activeId=id;s.timer={endsAt:null,remaining:item.duration};return true;
}
function cleanItem(item) {
  return {id:crypto.randomUUID(),title:str(item?.title,200),duration:duration(item?.duration),notes:str(item?.notes,4000),category:str(item?.category,100),onBallot:!!item?.onBallot};
}
function aggregate(vote) {
  const tally=Object.fromEntries(vote.options.map((o,i)=>[i,0]));
  for(const option of Object.values(vote.ballots)) if(Object.hasOwn(tally,option)) tally[option]++;
  return {question:vote.question,options:vote.options,tally,total:Object.keys(vote.ballots).length};
}
function closeVote(s) {
  if(s.vote) {s.results.push(aggregate(s.vote));s.vote=null;}
}
export function publicState(s,claims,now=Date.now()) {
  const {vote,...rest}=s;
  return {...rest,serverNow:now,isHost:claims.host,vote:vote?{...aggregate(vote),myVote:vote.ballots[claims.voter]??null}:null};
}
// A pure reducer. Only per-room pseudonyms for an open vote are stored. Closing a vote
// discards all individual ballots. No attendance history or names are recorded.
export function applyAction(s,claims,a,now=Date.now()) {
  if(a.type==="read") return null;
  if(s.ended) return "meeting_ended";
  if(a.type==="vote") {
    if(!s.vote || !Number.isInteger(a.option) || a.option<0 || a.option>=s.vote.options.length) return "invalid_vote";
    if(Object.hasOwn(s.vote.ballots,claims.voter)) return "already_voted";
    s.vote.ballots[claims.voter]=a.option;
  } else {
    if(!claims.host) return "host_only";
    switch(a.type) {
      case "title": {const title=str(a.title,200);if(!title)return "invalid_title";s.title=title;break;}
      case "add": {const item=cleanItem(a.item);if(!item.title || s.agenda.length>=100)return "invalid_item";s.agenda.push(item);if(!s.activeId)activate(s,item.id);break;}
      case "edit": {const item=s.agenda.find(i=>i.id===a.id),edit=cleanItem(a.item);if(!item||!edit.title)return "invalid_item";Object.assign(item,{...edit,id:item.id});if(item.id===s.activeId && s.timer.endsAt===null)s.timer.remaining=item.duration;break;}
      case "delete": {if(!s.agenda.some(i=>i.id===a.id))return "invalid_item";s.agenda=s.agenda.filter(i=>i.id!==a.id);if(s.activeId===a.id){s.activeId=null;s.timer={endsAt:null,remaining:0};if(s.agenda.length)activate(s,s.agenda[0].id);}break;}
      case "move": {const i=s.agenda.findIndex(x=>x.id===a.id),j=i+a.delta;if(i<0||![-1,1].includes(a.delta)||j<0||j>=s.agenda.length)return "invalid_move";[s.agenda[i],s.agenda[j]]=[s.agenda[j],s.agenda[i]];break;}
      case "import": {if(!Array.isArray(a.items)||a.items.length>100||s.vote||s.results.length||s.timer.endsAt!==null)return "invalid_import";const items=a.items.map(cleanItem);if(items.some(i=>!i.title))return "invalid_item";s.agenda=items;s.activeId=null;s.timer={endsAt:null,remaining:0};if(items.length)activate(s,items[0].id);break;}
      case "activate": if(!activate(s,a.id))return "invalid_item";break;
      case "next": {const i=s.agenda.findIndex(x=>x.id===s.activeId);if(i+1>=s.agenda.length)return "last_item";activate(s,s.agenda[i+1].id);break;}
      case "previous": {const i=s.agenda.findIndex(x=>x.id===s.activeId);if(i<=0)return "first_item";activate(s,s.agenda[i-1].id);break;}
      case "start": if(s.timer.endsAt===null && s.timer.remaining>0)s.timer.endsAt=now+s.timer.remaining*1000;break;
      case "pause": if(s.timer.endsAt!==null){s.timer.remaining=Math.max(0,Math.ceil((s.timer.endsAt-now)/1000));s.timer.endsAt=null;}break;
      case "reset": s.timer={endsAt:null,remaining:active(s)?.duration||0};break;
      case "extend": if(s.timer.endsAt!==null)s.timer.endsAt+=60000;else s.timer.remaining+=60;break;
      case "openVote": {const question=str(a.question,300),options=Array.isArray(a.options)?a.options.map(x=>str(x,100)):[];if(s.vote||s.results.length>=100||!question||options.length<2||options.length>10||options.some(o=>!o)||new Set(options).size!==options.length)return "invalid_poll";s.vote={question,options,ballots:{}};break;}
      case "closeVote":closeVote(s);break;
      case "end":closeVote(s);s.timer={endsAt:null,remaining:0};s.ended=true;break;
      default:return "unknown_action";
    }
  }
  s.revision++;return null;
}
export class DiscordMeetingRoom {
  constructor(state) {this.state=state;}
  async fetch(request) {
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
      const error=applyAction(s,claims,action,now);
      if(error)return {error,status:error==="host_only"?403:409};
      if(action.type!=="read")await tx.put("meeting",s);
      return {state:publicState(s,claims,now),expiresAt:s.expiresAt};
    });
    if(outcome.error)return fail(outcome.error,outcome.status);
    if(outcome.expiresAt && await this.state.storage.getAlarm() !== outcome.expiresAt) await this.state.storage.setAlarm(outcome.expiresAt);
    return reply(outcome);
  }
  async alarm(){await this.state.storage.deleteAll();}
}
