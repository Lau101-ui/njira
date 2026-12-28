"use client";

import { useState } from "react";

type DeliverySubmission = {
  id: string;
  revision: number;
  note: string;
  reviewNote: string | null;
  createdAt: Date | string;
  files: { id: string; originalName: string; contentType: string; sizeBytes: number }[];
};

export function MilestoneDeliveryPanel({ milestoneId, canUpload, submissions }: {
  milestoneId: string;
  canUpload: boolean;
  submissions: DeliverySubmission[];
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem("files") as HTMLInputElement | null;
    const files = input?.files;
    if (!files?.length) { setError("Choose at least one delivery file."); return; }
    if (note.trim().length < 10) { setError("Add a delivery note of at least 10 characters."); return; }
    const payload = new FormData();
    payload.set("note", note.trim());
    Array.from(files).forEach((file) => payload.append("files", file));
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/milestones/${milestoneId}/deliveries`, { method: "POST", body: payload });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not submit delivery.");
      window.location.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not submit delivery.");
    } finally { setBusy(false); }
  }

  return <section className="milestone-delivery-panel">
    <h4>Delivery history</h4>
    {submissions.length ? submissions.map((submission) => (
      <article className="milestone-submission" key={submission.id}>
        <div className="milestone-submission-heading"><strong>Revision {submission.revision}</strong><span>{new Date(submission.createdAt).toLocaleDateString("en-MW", { day: "numeric", month: "short", year: "numeric" })}</span></div>
        <p>{submission.note}</p>
        <ul>{submission.files.map((file) => (
          <li key={file.id}><a href={`/api/delivery-files/${file.id}/download`}>{file.originalName}</a><span>{(file.sizeBytes / 1024).toFixed(0)} KB</span></li>
        ))}</ul>
        {submission.reviewNote && <p className="milestone-review-note"><strong>Client feedback:</strong> {submission.reviewNote}</p>}
      </article>
    )) : <p className="workspace-copy">No files have been submitted for this milestone.</p>}
    {canUpload && <form className="milestone-delivery-form" onSubmit={submit}>
      <label>Delivery note<textarea value={note} onChange={(event) => setNote(event.target.value)} minLength={10} maxLength={2000} required placeholder="Explain what is included in this delivery." /></label>
      <label>Files (PDF, JPEG, PNG or WebP; up to 5 files, 4 MB combined)<input name="files" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" multiple required /></label>
      <button type="submit" disabled={busy}>{busy ? "Checking and uploading…" : "Submit delivery for review"}</button>
      <small>Files are checked by the configured malware scanner before private storage. Uploads remain unavailable until storage and scanning are configured.</small>
      {error && <p role="alert">{error}</p>}
    </form>}
  </section>;
}
