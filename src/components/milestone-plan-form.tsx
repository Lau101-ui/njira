"use client";

import { useState } from "react";

type Row = { title: string; description: string; amount: string; dueAt: string };

export function MilestonePlanForm({ proposalId, totalAmount, currency }: { proposalId: string; totalAmount: number; currency: string }) {
  const [rows, setRows] = useState<Row[]>([{ title: "", description: "", amount: String(totalAmount), dueAt: "" }]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const total = rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

  function change(index: number, key: keyof Row, value: string) {
    setRows((current) => current.map((row, i) => i === index ? { ...row, [key]: value } : row));
  }

  async function save() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/proposals/${proposalId}/milestones`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ milestones: rows.map((row) => ({ ...row, amount: Number(row.amount), dueAt: row.dueAt || null })) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save the plan.");
      setMessage("Delivery plan saved."); window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save the plan.");
    } finally { setBusy(false); }
  }

  return <div className="milestone-plan-form">
    <div className="milestone-plan-heading"><strong>Set delivery milestones</strong><span>AGREED TOTAL: {total.toLocaleString("en-MW")} / {totalAmount.toLocaleString("en-MW")} {currency}</span></div>
    {rows.map((row, index) => <fieldset className="milestone-plan-row" key={index}>
      <legend>Milestone {index + 1}</legend>
      <label>Deliverable<input value={row.title} maxLength={100} onChange={(event) => change(index, "title", event.target.value)} placeholder="e.g. First edit and review"/></label>
      <label>Amount ({currency})<input type="number" min="1" step="0.01" value={row.amount} onChange={(event) => change(index, "amount", event.target.value)}/></label>
      <label>Due date<input type="date" value={row.dueAt} onChange={(event) => change(index, "dueAt", event.target.value)}/></label>
      <label>What is included (optional)<textarea value={row.description} maxLength={1000} onChange={(event) => change(index, "description", event.target.value)} rows={2}/></label>
      {rows.length > 1 && <button type="button" className="milestone-remove" onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>Remove milestone</button>}
    </fieldset>)}
    <div className="milestone-plan-actions"><button type="button" disabled={rows.length >= 10 || busy} onClick={() => setRows((current) => [...current, { title: "", description: "", amount: "0", dueAt: "" }])}>Add milestone</button><button type="button" disabled={busy || Math.abs(total - totalAmount) > 0.009 || rows.some((row) => row.title.trim().length < 3 || Number(row.amount) <= 0)} onClick={save}>{busy ? "Saving…" : "Save delivery plan"}</button></div>
    {message && <p role="status">{message}</p>}
    <small>The milestone amounts must equal the accepted proposal total. This records scope and progress only; no funds are collected or held.</small>
  </div>;
}
