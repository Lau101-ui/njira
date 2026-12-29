"use client";
import { useState } from "react";

export function ProjectProposalForm({ briefId }: { briefId: string }) {
  const [open,setOpen]=useState(false),[message,setMessage]=useState(""),[amount,setAmount]=useState(""),[days,setDays]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setNotice("");
    try { const response=await fetch("/api/proposals",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({briefId,coverMessage:message,amount,estimatedDays:days})}); const data=await response.json(); if(!response.ok) throw new Error(data.error||"Your proposal could not be submitted."); setNotice("Proposal submitted. The client can now review it.");setMessage("");setAmount("");setDays("");setOpen(false); }
    catch(error){setNotice(error instanceof Error?error.message:"Something went wrong.");} finally{setBusy(false);}
  }
  return <div className="project-proposal"><button type="button" onClick={()=>{setOpen(!open);setNotice("");}}>{open?"Close":"Submit proposal"} <span aria-hidden="true">↗</span></button>
    {open&&<form onSubmit={submit}><label>How would you approach this project?<textarea required minLength={30} maxLength={3000} value={message} onChange={e=>setMessage(e.target.value)} placeholder="Explain your relevant experience, approach and what the client can expect."/></label><label>Your proposed fee (MWK)<input required type="number" min="1" step="1" value={amount} onChange={e=>setAmount(e.target.value)}/></label><label>Estimated delivery (days)<input type="number" min="1" max="365" step="1" value={days} onChange={e=>setDays(e.target.value)} placeholder="Optional"/></label><button type="submit" disabled={busy}>{busy?"Sending…":"Send proposal ↗"}</button></form>}
    {notice&&<p role="status">{notice}</p>}</div>;
}
