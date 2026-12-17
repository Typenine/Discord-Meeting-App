import React,{useEffect,useRef,useState} from "react";
import {DiscordSDK} from "@discord/embedded-app-sdk";
import "./discordMeeting.css";
const APP_ID=import.meta.env.VITE_DISCORD_CLIENT_ID || "1467595700689703012";
const API="/meeting-api/api/discord-native";
const messages={discord_setup_incomplete:"The commissioner needs to finish the Discord server configuration.",join_evw_activity_first:"Join the EvW voice channel and its running Activity, then retry.",league_members_only:"This Activity is restricted to league members.",discord_proxy_required:"Discord could not verify this Activity. Reopen it from the authorized voice channel.",meeting_expired:"This meeting has expired.",already_voted:"Your vote is already recorded.",host_only:"Only the meeting host can do that."};
async function request(path,body,instanceId){
  const r=await fetch(API+path,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,instanceId})});
  let data;try{data=await r.json();}catch{throw new Error("Meeting backend is unavailable. Check the Discord URL mapping.");}
  if(!r.ok)throw new Error(messages[data.error]||data.error||"Meeting service unavailable");
  return data;
}
const fmt=s=>String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");
function download(name,data){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const empty={title:"",duration:300,notes:"",category:"",onBallot:false};
export default function DiscordMeeting(){
  const [state,setState]=useState(null),[error,setError]=useState(""),[status,setStatus]=useState("Connecting to Discord…"),[attempt,setAttempt]=useState(0);
  const [layout,setLayout]=useState(0),[viewport,setViewport]=useState({width:window.innerWidth,height:window.innerHeight}),[tick,setTick]=useState(Date.now());
  const [busy,setBusy]=useState(false),[draft,setDraft]=useState(empty),[editing,setEditing]=useState(null),[showAgenda,setShowAgenda]=useState(false),[panel,setPanel]=useState("meeting");
  const [question,setQuestion]=useState(""),[options,setOptions]=useState("Yes, No, Abstain"),[title,setTitle]=useState("");
  const session=useRef(null),clock=useRef(0),version=useRef(-1),generation=useRef(0),file=useRef(null);
  useEffect(()=>{const onResize=()=>setViewport({width:window.innerWidth,height:window.innerHeight});window.addEventListener("resize",onResize);const timer=setInterval(()=>setTick(Date.now()),250);return()=>{window.removeEventListener("resize",onResize);clearInterval(timer);};},[]);
  function accept(data){
    if(data.waiting){setStatus("Waiting for the commissioner to open the meeting…");return;}
    if(!data.state||data.state.revision<version.current)return;
    version.current=data.state.revision;clock.current=data.state.serverNow-Date.now();setState(data.state);setStatus("Connected");setError("");
  }
  useEffect(()=>{
    let live=true,pollTimer,sdk,instance,layoutHandler;
    const run=++generation.current;version.current=-1;session.current=null;setState(null);setError("");setStatus("Connecting to Discord…");
    const alive=()=>live&&generation.current===run;
    async function poll(){
      if(!alive())return;
      try{if(session.current){const data=await request("/state",{type:"read"},session.current);if(alive())accept(data);}}catch(e){if(alive())setError(e.message);}
      finally{if(alive())pollTimer=setTimeout(poll,document.hidden?10000:3000);}
    }
    (async()=>{
      try{
        sdk=new DiscordSDK(APP_ID,{disableConsoleLogOverride:true});
        await sdk.ready();
        if(!alive())return;
        if(!sdk.guildId||!sdk.instanceId)throw new Error("Open this Activity inside the EvW Discord voice channel.");
        instance=sdk.instanceId;
        session.current=instance;
        layoutHandler=event=>{if(alive())setLayout(event.layout_mode??0);};
        if(typeof sdk.subscribeToLayoutModeUpdatesCompat==="function"){
          try{await sdk.subscribeToLayoutModeUpdatesCompat(layoutHandler);}catch{/* Responsive width fallback. */}
        }
        setStatus("Joining the meeting…");
        poll();
      }catch(e){if(alive()){setError(e.message||"Unable to connect to Discord.");setStatus("Not connected");}}
    })();
    return()=>{live=false;clearTimeout(pollTimer);session.current=null;if(sdk&&layoutHandler&&typeof sdk.unsubscribeFromLayoutModeUpdatesCompat==="function"){try{Promise.resolve(sdk.unsubscribeFromLayoutModeUpdatesCompat(layoutHandler)).catch(()=>{});}catch{}}};
  },[attempt]);
  async function act(action){
    if(!session.current||busy)return;
    setBusy(true);setError("");
    try{accept(await request("/state",action,session.current));}catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const compact=viewport.width<560||viewport.height<330||layout===1||layout===2;
  const wide=viewport.width>=680&&viewport.height>=200;
  const short=viewport.height<220;
  const manage=panel==="manage"&&state?.isHost&&!state.ended;
  const results=panel==="results";
  const item=state?.agenda.find(i=>i.id===state.activeId);
  const remaining=state?Math.max(0,state.timer.endsAt===null?state.timer.remaining:Math.ceil((state.timer.endsAt-tick-clock.current)/1000)):0;
  const index=state?.agenda.findIndex(i=>i.id===state.activeId)??-1;
  const host=state?.isHost&&!state.ended;
  const [confirmEnd,setConfirmEnd]=useState(false);
  if(!state)return <main className="dm"><h1>EvW Meeting</h1><p role="status">{status}</p>{error&&<><p role="alert">{error}</p><button onClick={()=>setAttempt(v=>v+1)}>Reconnect</button></>}</main>;
  return <main className={"dm"+(compact?" compact":"")+(wide?" wide":"")+(short?" short":"")}>
    <header className="dm-header"><h1 title={state.title}>{state.title}</h1><div className="dm-header-actions"><span className="dm-status">{state.ended?"Ended":error?"Offline":"Live"}</span>{host&&<button className="dm-tab" aria-pressed={manage} onClick={()=>setPanel(manage?"meeting":"manage")}>{manage?"Meeting":"Manage"}</button>}{state.results.length>0&&<button className="dm-tab" aria-pressed={results} onClick={()=>setPanel(results?"meeting":"results")}>{results?"Meeting":"Results"}</button>}</div></header>
    {error&&<div role="alert" className="dm-error">{error} <button onClick={()=>setAttempt(v=>v+1)}>Reconnect</button></div>}
    <div className={"dm-content"+(manage||results?" dm-detail":"")}>
    {!manage&&!results&&<><div className="dm-live"><section className="dm-now"><small>{index>=0?"ITEM "+(index+1)+" OF "+state.agenda.length:"AGENDA"}</small><div className="dm-current"><h2 title={item?.title}>{state.ended?"Meeting concluded":item?.title||"Waiting for agenda"}</h2><div className={"dm-time"+(remaining===0&&item?" dm-zero":"")}>{fmt(remaining)}</div></div>{state.agenda[index+1]&&<p className="dm-next" title={state.agenda[index+1].title}>Next: {state.agenda[index+1].title}</p>}
      {host&&<div className="dm-actions dm-timer-actions"><button className="dm-primary" disabled={busy||!item} onClick={()=>act({type:state.timer.endsAt===null?"start":"pause"})}>{state.timer.endsAt===null?(remaining===item?.duration?"Start":"Resume"):"Pause"}</button><button disabled={busy||!item} onClick={()=>act({type:"extend"})}>+60s</button><button disabled={busy||!item} onClick={()=>act({type:"reset"})}>Reset</button><button disabled={busy||index<=0} onClick={()=>act({type:"previous"})}>Previous</button><button disabled={busy||index>=state.agenda.length-1} onClick={()=>act({type:"next"})}>Next</button></div>}
    </section>
    {state.vote&&<section className="dm-vote"><h2>{state.vote.question}</h2><div className="dm-actions">{state.vote.options.map((o,i)=><button key={i} disabled={busy||state.vote.myVote!==null} onClick={()=>act({type:"vote",option:i})}>{o} · {state.vote.tally[i]}{state.vote.myVote===i?" (yours)":""}</button>)}</div><small>{state.vote.total} votes</small>{host&&<button disabled={busy} onClick={()=>act({type:"closeVote"})}>Close vote</button>}</section>}
    {!wide&&<div className="dm-quick"><button aria-expanded={showAgenda} onClick={()=>setShowAgenda(x=>!x)}>{showAgenda?"Hide agenda":"Agenda ("+state.agenda.length+")"}</button>{host&&state.agenda.length===0&&<button className="dm-primary" onClick={()=>setPanel("manage")}>Add an item</button>}</div>}
    </div>
    {(wide||showAgenda)&&<section className="dm-agenda"><div className="dm-section-head"><h2>Agenda</h2><span>{state.agenda.length} items</span>{host&&<button onClick={()=>setPanel("manage")}>Edit</button>}</div>{state.agenda.length===0&&<p>No items yet.</p>}{state.agenda.map((i,n)=><article key={i.id} className={i.id===state.activeId?"dm-active":""}><div className="dm-agenda-row"><span className="dm-number">{n+1}</span><strong>{i.title}</strong><small>{fmt(i.duration)}</small></div>{i.notes&&<p className="dm-notes">{i.notes}</p>}{(i.category||i.onBallot)&&<small>{i.category}{i.onBallot&&" · Ballot"}</small>}{host&&<button onClick={()=>act({type:"activate",id:i.id})} disabled={busy||i.id===state.activeId}>Discuss</button>}</article>)}</section>}
    </>}
    {manage&&<section className="dm-agenda dm-edit-agenda"><div className="dm-section-head"><h2>Edit agenda</h2><button onClick={()=>{setDraft(empty);setEditing(null);document.getElementById("dm-item-form")?.scrollIntoView({block:"nearest"});}}>Add item</button></div>{state.agenda.map((i,n)=><article key={i.id} className={i.id===state.activeId?"dm-active":""}><div className="dm-agenda-row"><span className="dm-number">{n+1}</span><strong>{i.title}</strong><small>{fmt(i.duration)}</small></div><div className="dm-actions"><button onClick={()=>{setDraft(i);setEditing(i.id);document.getElementById("dm-item-form")?.scrollIntoView({block:"nearest"});}} disabled={busy}>Edit</button><button onClick={()=>act({type:"move",id:i.id,delta:-1})} disabled={busy||n===0}>Up</button><button onClick={()=>act({type:"move",id:i.id,delta:1})} disabled={busy||n===state.agenda.length-1}>Down</button><button onClick={()=>act({type:"delete",id:i.id})} disabled={busy}>Remove</button></div></article>)}</section>}
    {manage&&<section className="dm-management"><h2>Host controls</h2><form onSubmit={e=>{e.preventDefault();act({type:"title",title});setTitle("");}}><label>Meeting title<input value={title} placeholder={state.title} onChange={e=>setTitle(e.target.value)} required maxLength={200}/></label><button disabled={busy||!title}>Update title</button></form>
      <form id="dm-item-form" onSubmit={e=>{e.preventDefault();act({type:editing?"edit":"add",id:editing,item:draft});setDraft(empty);setEditing(null);}}><h3>{editing?"Edit item":"Add agenda item"}</h3><label>Item<input required value={draft.title} maxLength={200} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><label>Duration (minutes)<input type="number" min="0" max="1440" value={draft.duration/60} onChange={e=>setDraft({...draft,duration:Number(e.target.value)*60})}/></label><label>Notes<textarea value={draft.notes} maxLength={4000} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label><label>Category<input value={draft.category} onChange={e=>setDraft({...draft,category:e.target.value})}/></label><label className="dm-check"><input type="checkbox" checked={draft.onBallot} onChange={e=>setDraft({...draft,onBallot:e.target.checked})}/> On ballot</label><button disabled={busy}>{editing?"Save changes":"Add item"}</button>{editing&&<button type="button" onClick={()=>{setEditing(null);setDraft(empty);}}>Cancel</button>}</form>
      <form onSubmit={e=>{e.preventDefault();act({type:"openVote",question,options:options.split(",").map(s=>s.trim())});}}><h3>Open a vote</h3><label>Question<input value={question} onChange={e=>setQuestion(e.target.value)} required/></label><label>Options, separated by commas<input value={options} onChange={e=>setOptions(e.target.value)} required/></label><button disabled={busy||!!state.vote}>Open vote</button></form>
      <div className="dm-actions"><button onClick={()=>download("evw-agenda.json",{items:state.agenda})}>Export agenda template</button><button onClick={()=>file.current?.click()} disabled={busy}>Import agenda template</button><input ref={file} type="file" accept=".json,application/json" hidden onChange={async e=>{try{const v=JSON.parse(await e.target.files[0].text());const items=(Array.isArray(v)?v:v.items).map(i=>({...i,duration:i.duration??i.durationSec??0}));await act({type:"import",items});}catch{setError("Invalid agenda template.");}e.target.value="";}}/></div>
      <button onClick={()=>setConfirmEnd(true)}>End meeting</button>{confirmEnd&&<div><p>End the meeting and erase individual open ballots after tallying?</p><button onClick={()=>{act({type:"end"});setConfirmEnd(false);}}>Confirm end</button><button onClick={()=>setConfirmEnd(false)}>Cancel</button></div>}
    </section>}
    {results&&<section className="dm-results"><h2>Completed votes</h2>{state.results.map((v,i)=><article key={i}><strong>{v.question}</strong>{v.options.map((o,j)=><p key={j}>{o}: {v.tally[j]}</p>)}</article>)}</section>}
    {(manage||results||state.ended)&&state.isHost&&<button onClick={()=>download("evw-meeting-record.json",{title:state.title,agenda:state.agenda,results:state.results})}>Export meeting record</button>}
    {(manage||results)&&<footer>Meeting records expire within 24 hours. Individual votes are discarded when each vote closes. <a href="/privacy.html">Privacy</a> · <a href="/terms.html">Terms</a></footer>}
    </div>
  </main>;
}
