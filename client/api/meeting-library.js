// Same-origin browser gateway. Discord and the website still use the same Worker library.
const SITE="https://discord-meeting-app.vercel.app";
const UPSTREAM="https://discord-agenda-activity-worker.patrickmmcnulty62.workers.dev/api/meeting-library";
const actions=new Set(["authStatus","setupPin","signIn","list","get","save","delete","getRecord","deleteRecord","logout"]);
export function createLibraryGateway(fetchUpstream=fetch){
 return async function handler(req,res){
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options","nosniff");
  if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({error:"method_not_allowed"});}
  // This gateway uses explicit PINs/bearer tokens, not cookies. A browser on
  // any deployment address must be able to call its own gateway. Refuse
  // cross-site browser requests and require JSON (no cross-origin form posts).
  const site=req.headers["sec-fetch-site"],origin=req.headers.origin,host=req.headers.host;
  if(site&&site!=="same-origin"&&site!=="none")return res.status(403).json({error:"origin_not_allowed"});
  if(site!=="same-origin"&&origin&&origin!=="null"&&origin!==SITE&&origin!==("https://"+host))return res.status(403).json({error:"origin_not_allowed"});
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]||""))return res.status(415).json({error:"invalid_content_type"});
  let action;try{action=typeof req.body==="string"?JSON.parse(req.body):req.body;if(!action||!actions.has(action.type))throw Error();}catch{return res.status(400).json({error:"invalid_action"});}
  const body=JSON.stringify(action);
  if(Buffer.byteLength(body)>600000)return res.status(413).json({error:"payload_too_large"});
  const headers={"Content-Type":"application/json",Origin:SITE};
  const auth=req.headers.authorization;
  if(typeof auth==="string"&&/^Bearer [a-f0-9]{48}$/.test(auth))headers.Authorization=auth;
  try{
   const r=await fetchUpstream(UPSTREAM,{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(15000)});
   if(!r.headers.get("content-type")?.includes("application/json"))return res.status(502).json({error:"library_invalid_upstream"});
   const data=await r.json();
   return res.status(r.status).json(data);
  }catch{return res.status(502).json({error:"library_connection_failed"});}
 };
}
export default createLibraryGateway();
