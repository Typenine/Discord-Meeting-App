// Private shared plan library. Browser access is paired once by an authenticated Discord host.
const PAIR_TTL=10*60000;
const SITE_ORIGINS=new Set(["https://discord-meeting-app.vercel.app","https://east-v-west.com","https://east-v-west-website.vercel.app"]);
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,"0")).join("");
const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,"0")).join("");
const validToken=v=>typeof v==="string"&&/^[a-f0-9]{48}$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9-]{36}$/i.test(v);
const text=(v,n)=>typeof v==="string"?v.trim().slice(0,n):"";
const json=(v,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"no-store"}});
const error=(v,status=400)=>json({error:v},status);
const key="private-meeting-library-v1";
export function cleanPlanItem(item){
 if(!item||typeof item!=="object")throw Error("invalid_item");
 const title=text(item.title,200),duration=Number(item.duration??item.durationSec??300);
 if(!title||!Number.isFinite(duration)||duration<0||duration>86400)throw Error("invalid_item");
 let preparedVote=null;
 if(item.preparedVote){
  const question=text(item.preparedVote.question,300),options=Array.isArray(item.preparedVote.options)?item.preparedVote.options.map(o=>text(o,100)):[];
  if(!question||options.length<2||options.length>10||options.some(o=>!o)||new Set(options).size!==options.length)throw Error("invalid_vote");
  preparedVote={question,options};
 }
 return {id:uuid(item.id)?item.id:crypto.randomUUID(),title,duration:Math.floor(duration),category:text(item.category,100),notes:text(item.notes,4000),suggestionId:uuid(item.suggestionId)?item.suggestionId:null,onBallot:!!item.onBallot,disposition:["pending","ballot","clarify","tabled","discussed"].includes(item.disposition)?item.disposition:"pending",preparedVote};
}
export function cleanPlan(plan){
 if(!plan||!text(plan.title,200)||!Array.isArray(plan.items)||plan.items.length>100)throw Error("invalid_plan");
 const items=plan.items.map(cleanPlanItem);
 if(JSON.stringify(items).length>100000)throw Error("plan_size_limit");
 if(new Set(items.map(i=>i.id)).size!==items.length)throw Error("duplicate_item");
 return {title:text(plan.title,200),date:/^\d{4}-\d{2}-\d{2}$/.test(plan.date||"")?plan.date:"",items};
}
function cleanRecord(record,source){
 const plan=cleanPlan({title:record.title,items:record.agenda});
 if(!Array.isArray(record.results)||record.results.length>100)throw Error("invalid_record");
 const results=record.results.map(v=>{
  const question=text(v.question,300),options=Array.isArray(v.options)?v.options.map(o=>text(o,100)):[];
  if(!question||options.length<2||options.length>10||options.some(o=>!o))throw Error("invalid_record");
  const tally=Object.fromEntries(options.map((_,i)=>[i,Math.max(0,Math.min(12,Math.floor(Number(v.tally?.[i])||0)))]));
  const total=Object.values(tally).reduce((a,b)=>a+b,0);if(total>12)throw Error("invalid_record");
  return {question,options,tally,total,agendaId:uuid(v.agendaId)?v.agendaId:null};
 });
 return {title:plan.title,agenda:plan.items,results,source,completedAt:Date.now(),planId:uuid(record.planId)?record.planId:null};
}
export function libraryStub(env){return env.DISCORD_MEETING_ROOM.get(env.DISCORD_MEETING_ROOM.idFromName("private-evw-library-v1"));}
export async function libraryCall(env,body){return libraryStub(env).fetch("https://native.internal/library",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});}
export async function handleLibraryWeb(request,env){
 const origin=request.headers.get("Origin");
 if(!SITE_ORIGINS.has(origin))return error("origin_not_allowed",403);
 const cors={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type, Authorization","Vary":"Origin","Cache-Control":"no-store"};
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(request.method!=="POST")return error("method_not_allowed",405);
 let response;
 try{
  const raw=await request.text();if(raw.length>600000)throw Error("payload_too_large");
  const action=JSON.parse(raw);
  // Never accept the privileged host flag or record source from a browser.
  const allowed=["pair","beginConnection","connectionStatus","cancelConnection","list","get","save","delete","getRecord","deleteRecord","logout","revoke"];
  if(!allowed.includes(action?.type))throw Error("invalid_action");
  response=await libraryCall(env,{action,token:(request.headers.get("Authorization")||"").replace(/^Bearer /,"")});
 }catch(e){response=error("library_request_failed",400);}
 return new Response(response.body,{status:response.status,headers:{...cors,"Content-Type":"application/json"}});
}
export async function handleLibraryStorage(storage,body){
 const {action,host,token:sessionToken,source}=body;
 if(!action||typeof action!=="object")return error("invalid_action");
 const now=Date.now(),type=action.type;
 const pairing=type==="pair"&&validToken(action.code)?await hash(action.code):null;
 const session=validToken(sessionToken)?await hash(sessionToken):null;
 return storage.transaction(async tx=>{
  const db=await tx.get(key)||{plans:{},records:{},sessions:{},pairs:{}};
  // Browser credentials are persistent until logout or host revocation.
  // Existing numeric expiry entries remain valid; do not invalidate already-paired browsers.
  for(const [k,v] of Object.entries(db.pairs))if(v<=now)delete db.pairs[k];
  db.connections??={};
  for(const [k,v] of Object.entries(db.connections))if(v.expiresAt<=now)delete db.connections[k];
  const label=id=>id.slice(0,6).toUpperCase();
  if(type==="beginConnection"){
   if(!session)return error("invalid_connection",400);
   if(db.sessions[session])return json({connected:true});
   if(!db.connections[session]&&Object.keys(db.connections).length>=8)return error("connection_limit",429);
   db.connections[session]??={createdAt:now,expiresAt:now+PAIR_TTL};
   await tx.put(key,db);return json({connected:false,label:label(session),expiresAt:db.connections[session].expiresAt});
  }
  if(type==="connectionStatus"){
   if(!session)return error("invalid_connection",400);
   if(db.sessions[session])return json({connected:true});
   if(!db.connections[session])return error("connection_expired",404);
   return json({connected:false,label:label(session),expiresAt:db.connections[session].expiresAt});
  }
  if(type==="cancelConnection"){
   if(!session)return error("invalid_connection",400);
   delete db.connections[session];delete db.sessions[session];await tx.put(key,db);return json({ok:true});
  }
  if(["listConnections","approveConnection","rejectConnection"].includes(type)){
   if(!host)return error("host_only",403);
   if(type==="listConnections")return json({connections:Object.entries(db.connections).map(([id,v])=>({id,label:label(id),createdAt:v.createdAt,expiresAt:v.expiresAt}))});
   if(typeof action.id!=="string"||!Object.hasOwn(db.connections,action.id))return error("connection_expired",404);
   if(type==="approveConnection"){
    if(Object.keys(db.sessions).length>=8)return error("session_limit",409);
    db.sessions[action.id]=true;
   }
   delete db.connections[action.id];await tx.put(key,db);return json({ok:true});
  }
  if(type==="createPair"){
   if(!host)return error("host_only",403);
   const code=token();db.pairs={[await hash(code)]:now+PAIR_TTL};await tx.put(key,db);
   return json({code,expiresIn:600});
  }
  if(type==="pair"){
   if(!pairing||!db.pairs[pairing])return error("invalid_pairing_code",403);
   if(Object.keys(db.sessions).length>=8)return error("session_limit",409);
   delete db.pairs[pairing];const credential=token();db.sessions[await hash(credential)]=true;await tx.put(key,db);
   return json({token:credential,expiresAt:null});
  }
  if(!host&&(!session||!db.sessions[session]))return error("library_sign_in_required",401);
  if(type==="list")return json({plans:Object.values(db.plans).sort((a,b)=>b.updatedAt-a.updatedAt),records:Object.values(db.records).sort((a,b)=>b.completedAt-a.completedAt)});
  if(type==="get"){const plan=uuid(action.id)&&db.plans[action.id]?await tx.get("plan:"+action.id):null;return plan?json({plan}):error("not_found",404);}
  if(type==="getRecord"){const record=uuid(action.id)&&db.records[action.id]?await tx.get("record:"+action.id):null;return record?json({record}):error("not_found",404);}
  if(type==="save"){
   let plan;try{plan=cleanPlan(action.plan);}catch(e){return error(e.message);}
   const existing=uuid(action.plan.id)?db.plans[action.plan.id]:null;
   if(action.plan.id&&!existing)return error("not_found",404);
   if(existing&&action.plan.revision!==existing.revision)return error("plan_conflict",409);
   if(!existing&&Object.keys(db.plans).length>=50)return error("plan_limit",409);
   const id=existing?.id||crypto.randomUUID(),saved={...plan,id,revision:(existing?.revision||0)+1,createdAt:existing?.createdAt||now,updatedAt:now};
   const {items,...meta}=saved;db.plans[id]={...meta,itemCount:items.length,duration:items.reduce((a,i)=>a+i.duration,0)};
   await tx.put("plan:"+id,saved);await tx.put(key,db);return json({plan:saved});
  }
  if(type==="delete"||type==="deleteRecord"){
   const collection=type==="delete"?db.plans:db.records;
   if(!uuid(action.id)||!collection[action.id])return error("not_found",404);
   delete collection[action.id];await tx.delete((type==="delete"?"plan:":"record:")+action.id);await tx.put(key,db);return json({ok:true});
  }
  if(type==="archive"){
   if(!host||!uuid(action.id))return error("host_only",403);
   if(db.records[action.id])return json({id:action.id,alreadySaved:true});
   if(Object.keys(db.records).length>=50)return error("record_limit",409);
   let record;try{record=cleanRecord(action.record,source==="test"?"test":"league");}catch(e){return error(e.message);}
   const saved={...record,id:action.id};if(JSON.stringify(saved).length>120000)return error("record_size_limit",409);
   const {agenda,results,...meta}=saved;db.records[action.id]={...meta,itemCount:agenda.length,voteCount:results.length};
   await tx.put("record:"+action.id,saved);await tx.put(key,db);return json({id:action.id});
  }
  if(type==="logout"){if(session)delete db.sessions[session];await tx.put(key,db);return json({ok:true});}
  if(type==="revoke"){db.sessions={};db.pairs={};db.connections={};await tx.put(key,db);return json({ok:true});}
  return error("invalid_action");
 });
}
