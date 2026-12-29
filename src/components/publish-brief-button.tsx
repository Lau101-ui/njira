"use client";
import { useState } from "react";

export function PublishBriefButton({briefId}:{briefId:string}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  async function publish(){
    if(!window.confirm("Publish this brief to the public NJIRA project board? Creators will be able to view it and submit proposals."))return;
    setBusy(true);setError("");
    try{const response=await fetch("/api/workspace/briefs/"+encodeURIComponent(briefId)+"/publish",{method:"POST"});const data=await response.json();if(!response.ok)throw new Error(data.error||"Could not publish this brief.");window.location.reload();}
    catch(e){setError(e instanceof Error?e.message:"Could not publish this brief.");setBusy(false);}
  }
  return <div className="brief-publish-action"><button type="button" onClick={publish} disabled={busy}>{busy?"Publishing…":"Review & publish ↗"}</button>{error&&<small role="alert">{error}</small>}</div>;
}
