"use client";

import { useState } from "react";

type Action = "SHORTLIST" | "ACCEPT" | "DECLINE";

export function ProposalDecisionButton({ proposalId, action, label }: { proposalId: string; action: Action; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide() {
    const prompt = action === "ACCEPT"
      ? "Accept this proposal? This awards the project and declines the other proposals. No payment or contract will be created yet."
      : action === "DECLINE" ? "Decline this proposal?" : "Add this creator to your shortlist?";
    if (!window.confirm(prompt)) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/proposals/${proposalId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The decision could not be saved.");
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The decision could not be saved.");
      setBusy(false);
    }
  }
  return <span className="proposal-decision-control"><button type="button" onClick={decide} disabled={busy}>{busy ? "Saving…" : label}</button>{error && <small role="alert">{error}</small>}</span>;
}
