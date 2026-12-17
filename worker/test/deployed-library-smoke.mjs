import assert from "node:assert/strict";
const SITE="https://discord-meeting-app.vercel.app";
const WORKER="https://discord-agenda-activity-worker.patrickmmcnulty62.workers.dev";
const endpoint=WORKER+"/api/meeting-library";
const get=(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(20000),redirect:"error"});
const pre=await get(endpoint,{method:"OPTIONS",headers:{Origin:SITE,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization,content-type"}});
assert.equal(pre.status,204);assert.equal(pre.headers.get("access-control-allow-origin"),SITE);
assert.match(pre.headers.get("access-control-allow-headers"),/authorization/i);
const denied=await get(endpoint,{method:"POST",headers:{Origin:SITE,"Content-Type":"application/json"},body:JSON.stringify({type:"list"})});
assert.equal(denied.status,401);assert.equal((await denied.json()).error,"library_sign_in_required");assert.equal(denied.headers.get("access-control-allow-origin"),SITE);
const rejected=await get(endpoint,{method:"POST",headers:{Origin:"https://untrusted.example","Content-Type":"application/json"},body:JSON.stringify({type:"list"})});
assert.equal(rejected.status,403);
for(const path of ["/api/discord-native/state","/meeting-api/api/discord-native/state"]){
 const r=await get(WORKER+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"libraryList",instanceId:"deployment-verification"})});
 assert.equal(r.status,401);assert.equal((await r.json()).error,"discord_proxy_required");
}
const html=await (await get(SITE+"/")).text();
const scripts=[...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/g)].map(m=>new URL(m[1],SITE).href);
assert.ok(scripts.length,"No frontend script found");
const bundle=(await Promise.all(scripts.map(async url=>(await get(url)).text()))).join("\n");
for(const marker of [WORKER+"/api/meeting-library","/meeting-api/api/discord-native","Load saved meeting","Pair website","Completed records"]){assert.ok(bundle.includes(marker),"Missing deployed frontend marker: "+marker);}
console.log("Production website bundle and both Worker entry points verified; CORS and unauthenticated access controls passed. No production meeting data was read or written.");
