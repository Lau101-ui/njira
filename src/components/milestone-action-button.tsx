"use client";

import { useState } from "react";

export function MilestoneActionButton({ milestoneId, action, label }: { milestoneId: string; action: "START" | "SUBMIT" | "APPROVE" | "REQUEST_REVISION"; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if ((action === "APPROVE" || action === "REQUEST_REVISION") && !window.confirm(action === "APPROVE" ? "Approve this submitted milestone?" : "Request changes and return this milestone to the creator?")) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/milestones/${milestoneId}/progress`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update milestone.");
      window.location.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update milestone."); }
    finally { setBusy(false); }
  }
  return <span className="milestone-action-wrap"><button type="button" disabled={busy} onClick={run}>{busy ? "Updating…" : label}</button>{error && <small role="alert">{error}</small>}</span>;
}
