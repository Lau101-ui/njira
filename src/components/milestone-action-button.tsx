"use client";

import { useState } from "react";

export function MilestoneActionButton({ milestoneId, action, label }: { milestoneId: string; action: "START" | "APPROVE" | "REQUEST_REVISION"; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    let note = "";
    if (action === "REQUEST_REVISION") {
      const value = window.prompt("Describe the changes needed (at least 10 characters):");
      if (value === null) return;
      note = value.trim();
      if (note.length < 10 || note.length > 2000) { setError("Enter a review note between 10 and 2,000 characters."); return; }
    }
    if (action === "APPROVE" && !window.confirm("Approve this submitted milestone? This records sign-off only; it does not release funds.")) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/milestones/${milestoneId}/progress`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, note })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update milestone.");
      window.location.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update milestone."); }
    finally { setBusy(false); }
  }
  return <span className="milestone-action-wrap"><button type="button" disabled={busy} onClick={run}>{busy ? "Updating…" : label}</button>{error && <small role="alert">{error}</small>}</span>;
}
