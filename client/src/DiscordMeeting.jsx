import React,{useEffect,useRef,useState} from "react";
import {DiscordSDK} from "@discord/embedded-app-sdk";
import "./discordMeeting.css";
import {TEAMS,teamById} from "../../shared/league-teams.mjs";
const APP_ID=import.meta.env.VITE_DISCORD_CLIENT_ID || "1467595700689703012";
const API="/meeting-api/api/discord-native";
const messages={discord_setup_incomplete:"The commissioner needs to finish the Discord server configuration.",join_evw_activity_first:"Join the EvW voice channel and its running Activity, then retry.",league_members_only:"This Activity is restricted to league members.",discord_proxy_required:"Discord could not verify this Activity. Reopen it from the authorized voice channel.",meeting_expired:"This meeting has expired.",already_voted:"Your vote is already recorded.",vote_closed:"This vote has closed or changed. Review the current vote.",host_only:"Only the meeting host can do that.",team_full:"All representative seats for this team are claimed. Ask the host to release a seat.",team_locked:"Your team is locked for this meeting. Ask the host to correct it.",select_team_first:"Select your team before voting.",cannot_release_team:"Close the current vote before changing team assignments.",ballot_unavailable:"The league ballot is temporarily unavailable. Try again.",ballot_auth_failed:"The league website rejected the host verification. Reopen the Activity and retry.",ballot_redirected:"The league website redirected the import request.",ballot_endpoint_missing:"The league website ballot endpoint is not deployed.",ballot_website_error:"The website could not load its ballot data. Check the website’s Upcoming Ballot.",ballot_invalid_response:"The website returned an invalid ballot response.",ballot_network_error:"The meeting backend could not reach the league website.",agenda_limit:"Adding the ballot would exceed the 100-item agenda limit."};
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
function TeamLogo({team}){const [failed,setFailed]=useState(false);return <span className="dm-team-logo" style={{borderColor:team.primary,background:team.secondary+"26"}}>{failed?team.name.split(" ").map(s=>s[0]).join("").slice(0,3):<img alt="" src={API+"/logo/"+team.id} onError={()=>setFailed(true)}/>}</span>;}
function AgendaEntry({item,number}){
  const title=<><span className="dm-number">{number}</span><strong>{item.title}</strong><small>{fmt(item.duration)}</small></>;
  if(!item.notes&&!item.category&&!item.onBallot)return <div className="dm-agenda-row">{title}</div>;
  return <details className="dm-agenda-details">
    <summary className="dm-agenda-row">{title}<span className="dm-agenda-chevron" aria-hidden="true"/></summary>
    <div className="dm-agenda-info">
      {item.notes&&<p className="dm-notes">{item.notes}</p>}
      {(item.category||item.onBallot)&&<small>{[item.category,item.onBallot?"Ballot":""].filter(Boolean).join(" · ")}</small>}
    </div>
  </details>;
}
export default function DiscordMeeting(){
  const [state,setState]=useState(null),[error,setError]=useState(""),[status,setStatus]=useState("Connecting to Discord…"),[notice,setNotice]=useState(""),[attempt,setAttempt]=useState(0);
  const [layout,setLayout]=useState(0),[viewport,setViewport]=useState({width:window.innerWidth,height:window.innerHeight}),[tick,setTick]=useState(Date.now());
  const [busy,setBusy]=useState(false),[draft,setDraft]=useState(empty),[editing,setEditing]=useState(null),[showAgenda,setShowAgenda]=useState(false),[panel,setPanel]=useState("meeting");
  const [question,setQuestion]=useState(""),[options,setOptions]=useState(["Yes","No","Abstain"]),[title,setTitle]=useState("");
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
    try{const data=await request("/state",action,session.current);accept(data);if(action.type==="end")setLibraryMessage(data.recordArchived?"Completed record saved to the website.":"Meeting ended; record archive failed. Use Save record to library or export a copy.");if(action.type==="importUpcomingBallot")setNotice(data.importedCount?data.importedCount+" ballot proposal(s) added to the agenda.":"No new ballot proposals to add.");}catch(e){setError(e.message);if(action.type==="importUpcomingBallot")setNotice(e.message);}finally{setBusy(false);}
  }
  const compact=viewport.width<560||viewport.height<330||layout===1||layout===2;
  const wide=viewport.width>=680&&viewport.height>=200;
  const short=viewport.height<220;
  const manage=panel==="manage"&&state?.isHost&&!state.ended;
  const results=panel==="results";
  const attendancePanel=panel==="attendance"||(!state?.myTeam&&!state?.ended);
  const present=state?.attendance?.filter(t=>t.representatives>0).length||0;
  const item=state?.agenda.find(i=>i.id===state.activeId);
  const remaining=state?Math.max(0,state.timer.endsAt===null?state.timer.remaining:Math.ceil((state.timer.endsAt-tick-clock.current)/1000)):0;
  const index=state?.agenda.findIndex(i=>i.id===state.activeId)??-1;
  const host=state?.isHost&&!state.ended;
  const [confirmEnd,setConfirmEnd]=useState(false);
  const [libraryOpen,setLibraryOpen]=useState(false),[plans,setPlans]=useState([]),[libraryMessage,setLibraryMessage]=useState("");
  async function libraryAction(action){if(!session.current||busy)return;setBusy(true);setLibraryMessage("");try{const data=await request("/state",action,session.current);if(action.type==="libraryList"){setPlans(data.plans||[]);setLibraryOpen(true);}if(action.type==="libraryLoad"){accept(data);setLibraryOpen(false);setPanel("meeting");}if(action.type==="librarySave")setLibraryMessage("Meeting plan saved to the website.");if(action.type==="libraryArchive")setLibraryMessage(data.recordArchived?"Meeting record saved to the website.":"Record could not be saved. Export a copy.");}catch(e){setLibraryMessage(e.message);}finally{setBusy(false);}}
  const [record,setRecord]=useState(null),[recordNotice,setRecordNotice]=useState("");
  const recordText=useRef(null);
  function openRecord(){setRecord({title:state.title,agenda:state.agenda,results:state.results,source:state.isTestServer?"test":"league"});setRecordNotice("");}
  async function copyRecord(){try{await navigator.clipboard.writeText(JSON.stringify(record,null,2));setRecordNotice("Meeting record copied.");}catch{recordText.current?.focus();recordText.current?.select();setRecordNotice("Automatic clipboard access is unavailable. Press Ctrl+C or Command+C to copy the selected record.");}}
  if(!state)return <main className="dm"><h1>EvW Meeting</h1><p role="status">{status}</p>{error&&<><p role="alert">{error}</p><button onClick={()=>setAttempt(v=>v+1)}>Reconnect</button></>}</main>;
  return <main className={"dm"+(compact?" compact":"")+(wide?" wide":"")+(short?" short":"")}>
    <header className="dm-header"><h1 title={state.title}>{state.title}</h1><div className="dm-header-actions"><span className="dm-status">{state.ended?"Ended":error?"Offline":"Live"}</span>{!state.ended&&<button className="dm-tab" aria-pressed={attendancePanel} onClick={()=>setPanel(attendancePanel?"meeting":"attendance")}>{present}/12 teams</button>}{host&&<button className="dm-tab" aria-pressed={manage} onClick={()=>setPanel(manage?"meeting":"manage")}>{manage?"Meeting":"Manage"}</button>}{state.results.length>0&&<button className="dm-tab" aria-pressed={results} onClick={()=>setPanel(results?"meeting":"results")}>{results?"Meeting":"Results"}</button>}</div></header>
    {error&&<div role="alert" className="dm-error">{error} <button onClick={()=>setAttempt(v=>v+1)}>Reconnect</button></div>}
    <div className={"dm-content"+(manage||results||attendancePanel?" dm-detail":"")}>
    {attendancePanel&&!manage&&!results&&<section className="dm-team-panel"><div className="dm-section-head"><h2>{state.myTeam?"Team attendance":"Select your team"}</h2><span>{present}/12 teams · {(state.attendance||[]).reduce((n,t)=>n+t.representatives,0)} reps</span></div>{!state.myTeam&&<p>Choose your league team. Two representatives may join Double Trouble and Cake Eaters; every team gets one vote.</p>}{state.myTeam&&<p>Representing {teamById(state.myTeam)?.name}. Presence is based on recent Activity connection.</p>}<div className="dm-team-grid">{TEAMS.map(t=>{const a=state.attendance?.find(v=>v.teamId===t.id)||{representatives:0,claimed:0,voted:false};return <div key={t.id} className={"dm-team-card"+(a.representatives?" present":"")+(state.myTeam===t.id?" mine":"")}><button className="dm-team-select" disabled={busy||!!state.myTeam||a.claimed>=t.capacity} onClick={async()=>{await act({type:"selectTeam",teamId:t.id});setPanel("meeting");}}><TeamLogo team={t}/><strong>{t.name}</strong><small>{a.representatives}/{t.capacity} present{a.voted?" · Voted":""}</small></button>{host&&state.vote&&a.voted&&<button onClick={()=>{if(confirm("Reset "+t.name+" vote?"))act({type:"resetTeamVote",teamId:t.id});}}>Reset vote</button>}{host&&!state.vote&&a.claimed>0&&<button onClick={()=>{if(confirm("Release all claims for "+t.name+"?"))act({type:"releaseTeam",teamId:t.id});}}>Release</button>}</div>})}</div></section>}
    {!manage&&!results&&!attendancePanel&&<><div className="dm-live"><section className="dm-now"><small>{index>=0?"ITEM "+(index+1)+" OF "+state.agenda.length:"AGENDA"}</small><div className="dm-current"><h2 title={item?.title}>{state.ended?"Meeting concluded":item?.title||"Waiting for agenda"}</h2><div className={"dm-time"+(remaining===0&&item?" dm-zero":"")}>{fmt(remaining)}</div></div>{state.agenda[index+1]&&<p className="dm-next" title={state.agenda[index+1].title}>Next: {state.agenda[index+1].title}</p>}
      {host&&<div className="dm-actions dm-timer-actions"><button className="dm-primary" disabled={busy||!item} onClick={()=>act({type:state.timer.endsAt===null?"start":"pause"})}>{state.timer.endsAt===null?(remaining===item?.duration?"Start":"Resume"):"Pause"}</button><button disabled={busy||!item} onClick={()=>act({type:"extend"})}>+60s</button><button disabled={busy||!item} onClick={()=>act({type:"reset"})}>Reset</button><button disabled={busy||index<=0} onClick={()=>act({type:"previous"})}>Previous</button><button disabled={busy||index>=state.agenda.length-1} onClick={()=>act({type:"next"})}>Next</button></div>}
    {host&&item?.preparedVote&&!state.vote&&<button className="dm-primary" disabled={busy} onClick={()=>act({type:"openVote",...item.preparedVote})}>Open prepared vote</button>}
    </section>
    {state.vote&&<section className="dm-vote"><h2>{state.vote.question}</h2><div className="dm-actions">{state.vote.options.map((o,i)=><button key={i} aria-pressed={state.vote.myVote===i} className={state.vote.myVote===i?"dm-vote-selected":""} disabled={busy||!state.myTeam} onClick={()=>act({type:"setVote",voteId:state.vote.voteId??null,option:state.vote.myVote===i?null:i})}>{o} · {state.vote.tally[i]}{state.vote.myVote===i?" (yours)":""}</button>)}</div><small>{state.vote.total}/12 teams voted{state.vote.myVote!==null?" · Your team has voted":""}</small><p className="dm-vote-hint">Select a different option to change your vote, or click your selected option again to withdraw it. Votes are final when closed. Both representatives share one team vote.</p>{host&&<button disabled={busy} onClick={()=>act({type:"closeVote"})}>Close vote</button>}</section>}
    {!wide&&<div className="dm-quick"><button aria-expanded={showAgenda} onClick={()=>setShowAgenda(x=>!x)}>{showAgenda?"Hide agenda":"Agenda ("+state.agenda.length+")"}</button>{host&&state.agenda.length===0&&<button className="dm-primary" onClick={()=>setPanel("manage")}>Add an item</button>}</div>}
    </div>
    {(wide||showAgenda)&&<section className="dm-agenda"><div className="dm-section-head"><h2>Agenda</h2><span>{state.agenda.length} items</span>{host&&<button onClick={()=>setPanel("manage")}>Edit</button>}</div>{state.agenda.length===0&&<p>No items yet.</p>}{state.agenda.map((i,n)=><article key={i.id} className={i.id===state.activeId?"dm-active":""}><AgendaEntry item={i} number={n+1}/>{host&&<><button onClick={()=>act({type:"activate",id:i.id})} disabled={busy||i.id===state.activeId}>Discuss</button>{i.suggestionId&&<select aria-label={"Disposition for "+i.title} value={i.disposition||"pending"} disabled={busy} onChange={e=>act({type:"disposition",id:i.id,value:e.target.value})}><option value="pending">Pending</option><option value="ballot">Advance to ballot</option><option value="clarify">Needs clarification</option><option value="tabled">Tabled</option><option value="discussed">Discussed</option></select>}</>}</article>)}</section>}
    </>}
    {manage&&<section className="dm-agenda dm-edit-agenda"><div className="dm-section-head"><h2>Edit agenda</h2><button className="dm-primary" disabled={busy} onClick={()=>{setNotice("");act({type:"importUpcomingBallot"});}}>Import Upcoming Ballot</button><button onClick={()=>{setDraft(empty);setEditing(null);document.getElementById("dm-item-form")?.scrollIntoView({block:"nearest"});}}>Add item</button></div>{notice&&<p role="status">{notice}</p>}<small>Imports new proposals from the website without replacing the agenda. Already imported proposals are skipped.</small>{state.agenda.map((i,n)=><article key={i.id} className={i.id===state.activeId?"dm-active":""}><div className="dm-agenda-row"><span className="dm-number">{n+1}</span><strong>{i.title}</strong><small>{fmt(i.duration)}</small></div><div className="dm-actions"><button onClick={()=>{setDraft(i);setEditing(i.id);document.getElementById("dm-item-form")?.scrollIntoView({block:"nearest"});}} disabled={busy}>Edit</button><button onClick={()=>act({type:"move",id:i.id,delta:-1})} disabled={busy||n===0}>Up</button><button onClick={()=>act({type:"move",id:i.id,delta:1})} disabled={busy||n===state.agenda.length-1}>Down</button><button onClick={()=>act({type:"delete",id:i.id})} disabled={busy}>Remove</button></div></article>)}</section>}
    {manage&&<section className="dm-management"><h2>Host controls</h2><div className="dm-actions"><button className="dm-primary" disabled={busy||state.started} onClick={()=>libraryAction({type:"libraryList"})}>Load saved meeting</button><button disabled={busy||!state.agenda.length} onClick={()=>libraryAction({type:"librarySave",plan:{title:state.title,items:state.agenda}})}>Save as meeting plan</button></div>{state.started&&<small>Saved plans can only be loaded before the meeting timer or first vote starts.</small>}{libraryOpen&&<div className="dm-library"><h3>Saved meetings</h3>{!plans.length&&<p>No saved meetings. Create one on the meeting website.</p>}{plans.map(p=><article key={p.id}><strong>{p.title}</strong><small>{p.date||"Unscheduled"} · {p.itemCount} items · {fmt(p.duration)}</small><button disabled={busy} onClick={()=>{if(!state.agenda.length||confirm("Replace the current agenda with this saved meeting?"))libraryAction({type:"libraryLoad",id:p.id});}}>Load meeting</button></article>)}<button onClick={()=>setLibraryOpen(false)}>Close list</button></div>}<form onSubmit={e=>{e.preventDefault();act({type:"title",title});setTitle("");}}><label>Meeting title<input value={title} placeholder={state.title} onChange={e=>setTitle(e.target.value)} required maxLength={200}/></label><button disabled={busy||!title}>Update title</button></form>
      <form id="dm-item-form" onSubmit={e=>{e.preventDefault();act({type:editing?"edit":"add",id:editing,item:draft});setDraft(empty);setEditing(null);}}><h3>{editing?"Edit item":"Add agenda item"}</h3><label>Item<input required value={draft.title} maxLength={200} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><label>Duration (minutes)<input type="number" min="0" max="1440" value={draft.duration/60} onChange={e=>setDraft({...draft,duration:Number(e.target.value)*60})}/></label><label>Notes<textarea value={draft.notes} maxLength={4000} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label><label>Category<input value={draft.category} onChange={e=>setDraft({...draft,category:e.target.value})}/></label><label className="dm-check"><input type="checkbox" checked={draft.onBallot} onChange={e=>setDraft({...draft,onBallot:e.target.checked})}/> On ballot</label><button disabled={busy}>{editing?"Save changes":"Add item"}</button>{editing&&<button type="button" onClick={()=>{setEditing(null);setDraft(empty);}}>Cancel</button>}</form>
      <form onSubmit={e=>{e.preventDefault();act({type:"openVote",question,options:options.map(s=>s.trim()).filter(Boolean)});}}><h3>Open a vote</h3><label>Question<input value={question} onChange={e=>setQuestion(e.target.value)} required/></label><div className="dm-actions"><button type="button" onClick={()=>setOptions(["Yes","No","Abstain"])}>Yes / No / Abstain</button><button type="button" onClick={()=>setOptions(["Yes","No"])}>Yes / No</button><button type="button" onClick={()=>setOptions(["",""])}>Custom choices</button></div>{options.map((o,i)=><div className="dm-choice" key={i}><input aria-label={"Option "+(i+1)} placeholder={"Option "+(i+1)} value={o} onChange={e=>setOptions(old=>old.map((v,j)=>i===j?e.target.value:v))} required/><button type="button" disabled={options.length<=2} onClick={()=>setOptions(old=>old.filter((_,j)=>i!==j))}>Remove</button></div>)}<button type="button" disabled={options.length>=10} onClick={()=>setOptions(old=>[...old,""])}>Add option</button><button disabled={busy||!!state.vote}>Open vote</button></form>
      <div className="dm-actions"><button onClick={()=>download("evw-agenda.json",{items:state.agenda})}>Export agenda template</button><button onClick={()=>file.current?.click()} disabled={busy}>Import Meeting Studio agenda</button><input ref={file} type="file" accept=".json,application/json" hidden onChange={async e=>{try{const v=JSON.parse(await e.target.files[0].text());const items=(Array.isArray(v)?v:v.items??v.agenda).map(i=>({...i,duration:i.duration??i.durationSec??0}));await act({type:"import",items,title:v.title});}catch{setError("Invalid agenda template.");}e.target.value="";}}/></div>
      <button onClick={()=>setConfirmEnd(true)}>End meeting</button>{confirmEnd&&<div><p>End the meeting and erase individual open ballots after tallying?</p><button onClick={()=>{act({type:"end"});setConfirmEnd(false);}}>Confirm end</button><button onClick={()=>setConfirmEnd(false)}>Cancel</button></div>}
    </section>}
    {results&&<section className="dm-results"><h2>Completed votes</h2>{state.results.map((v,i)=><article key={i}><strong>{v.question}</strong>{v.options.map((o,j)=><p key={j}>{o}: {v.tally[j]}</p>)}</article>)}</section>}
    {(manage||results||state.ended)&&state.isHost&&<div className="dm-actions"><button onClick={openRecord}>Export meeting record</button>{state.ended&&<button disabled={busy} onClick={()=>libraryAction({type:"libraryArchive"})}>Save record to library</button>}</div>}{state.isHost&&libraryMessage&&<p role="status">{libraryMessage}</p>}
    {record&&state.isHost&&<section className="dm-record-panel" role="region" aria-label="Meeting record"><div className="dm-section-head"><h2>Meeting record</h2><button onClick={()=>{setRecord(null);setRecordNotice("");}}>Close</button></div><p>Save the agenda, discussion notes, proposal dispositions and final vote totals for league records or import them into the website’s Meeting Studio. Individual team votes and Discord identities are not included.</p>{state.vote&&<p>Open votes are excluded. Close voting and export again to include the final result.</p>}<p><strong>{record.title}</strong> · {record.agenda.length} agenda items · {record.results.length} completed votes{record.source==="test"?" · Test meeting":""}</p><div className="dm-actions"><button className="dm-primary" onClick={copyRecord}>Copy meeting record</button><button onClick={()=>{download("evw-meeting-record.json",record);setRecordNotice("Download requested. If Discord blocks the file, copy the record instead.");}}>Download JSON</button></div>{recordNotice&&<p role="status">{recordNotice}</p>}<label>Record for Meeting Studio<textarea ref={recordText} readOnly rows={7} value={JSON.stringify(record,null,2)} onFocus={e=>e.currentTarget.select()}/></label><small>In the website Meeting Studio, use Import agenda / meeting record or Paste meeting record. Save the record before the meeting expires.</small></section>}
    {(manage||results)&&<footer>Meeting records expire within 24 hours. Team ballot choices are discarded when each vote closes; temporary team assignments are cleared at meeting end. <a href="/privacy.html">Privacy</a> · <a href="/terms.html">Terms</a></footer>}
    </div>
  </main>;
}
