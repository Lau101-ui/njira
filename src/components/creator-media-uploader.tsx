"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  abortCreatorMediaUpload,
  resumeCreatorMediaVideoUpload,
  uploadCreatorMediaFile,
  type CreatorMediaUploadProgress,
  type CreatorMediaType
} from "@/lib/creator-media-upload";

type Asset = {
  id: string;
  type: CreatorMediaType;
  status: string;
  displayName: string;
  expectedSizeBytes: number;
  actualSizeBytes: number | null;
  createdAt: string;
};

const PENDING_VIDEO_KEY = "njira:creator-media:pending-video";

function formatBytes(bytes: number | null) {
  if (bytes === null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getMediaType(file: File): CreatorMediaType | null {
  if (file.type.startsWith("image/")) return "IMAGE";
  if (file.type.startsWith("video/")) return "VIDEO";
  if (file.type === "application/pdf") return "PDF";
  return null;
}

export function CreatorMediaUploader({ assets, projects }: { assets: Asset[]; projects: { id: string; title: string }[] }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const uploadTokenRef = useRef<{ assetId: string; token: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [projectId, setProjectId] = useState("");
  const [pendingVideoId, setPendingVideoId] = useState("");
  const [progress, setProgress] = useState<CreatorMediaUploadProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setPendingVideoId(window.localStorage.getItem(PENDING_VIDEO_KEY) ?? "");
  }, []);

  function rememberPendingVideo(assetId: string) {
    setPendingVideoId(assetId);
    window.localStorage.setItem(PENDING_VIDEO_KEY, assetId);
  }

  function clearPendingVideo(assetId?: string) {
    const current = window.localStorage.getItem(PENDING_VIDEO_KEY);
    if (!assetId || current === assetId) {
      window.localStorage.removeItem(PENDING_VIDEO_KEY);
      setPendingVideoId("");
    }
  }

  async function startUpload() {
    if (!file || busy) return;
    const type = getMediaType(file);
    if (!type) {
      setError("Choose a JPEG, PNG, WebP, AVIF, MP4, WebM, QuickTime or PDF file.");
      return;
    }
    if (type === "VIDEO" && pendingVideoId) {
      setError("Resume or finish the interrupted video before starting another video upload.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setProgress(null);
    uploadTokenRef.current = null;
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await uploadCreatorMediaFile(file, {
        type,
        projectId: type === "PDF" ? null : projectId || null,
        signal: controller.signal,
        onIntentCreated: (assetId) => {
          if (type === "VIDEO") rememberPendingVideo(assetId);
        },
        onUploadToken: (assetId, token) => {
          uploadTokenRef.current = { assetId, token };
        },
        onProgress: setProgress
      });
      if (type === "VIDEO") clearPendingVideo(result.assetId);
      setNotice("Upload received. NJIRA will verify, scan and prepare it before it can be used as a preview.");
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      router.refresh();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        const token = uploadTokenRef.current as { assetId: string; token: string } | null;
        if (type === "VIDEO") {
          setNotice("Video upload paused. Keep its asset ID and reselect the same file to resume later.");
        } else if (token) {
          try {
            await abortCreatorMediaUpload(token.assetId, token.token);
            setNotice("Upload cancelled. Its private upload intent has been closed.");
          } catch {
            setError("Upload stopped in this browser, but server-side cancellation could not be confirmed. The private intent will expire automatically.");
          }
        } else {
          setNotice("Upload stopped.");
        }
      } else {
        setError(caught instanceof Error ? caught.message : "The upload could not be completed.");
      }
      router.refresh();
    } finally {
      controllerRef.current = null;
      uploadTokenRef.current = null;
      setBusy(false);
    }
  }

  async function resumeUpload() {
    if (!file || !pendingVideoId || busy) return;
    if (getMediaType(file) !== "VIDEO") {
      setError("Select the same video file to resume the interrupted upload.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setProgress(null);
    uploadTokenRef.current = null;
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await resumeCreatorMediaVideoUpload(file, pendingVideoId, {
        signal: controller.signal,
        onUploadToken: (assetId, token) => {
          uploadTokenRef.current = { assetId, token };
        },
        onProgress: setProgress
      });
      clearPendingVideo(result.assetId);
      setNotice("Video upload resumed and received. NJIRA will verify, scan and prepare it before it can be used as a preview.");
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      router.refresh();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        setNotice("Resume stopped. You can continue later using the same asset ID.");
      } else {
        setError(caught instanceof Error ? caught.message : "The video could not be resumed.");
      }
      router.refresh();
    } finally {
      controllerRef.current = null;
      uploadTokenRef.current = null;
      setBusy(false);
    }
  }


  async function deleteAsset(asset: Asset) {
    if (busy || !window.confirm(`Permanently delete “${asset.displayName}” from your NJIRA media library? This also removes it from any portfolio project.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/creator-media/assets/${asset.id}`, {
        method: "DELETE", credentials: "same-origin", cache: "no-store"
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 202) throw new Error(payload.error || "Media could not be deleted.");
      setNotice("Media is private and queued for permanent deletion from storage. Your quota will update after cleanup finishes.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Media could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  function cancelUpload() {
    controllerRef.current?.abort();
  }

  return (
    <section className="workspace-panel creator-media-panel">
      <p className="eyebrow">CREATOR MEDIA / PRIVATE INTAKE</p>
      <h2>Bring your work into NJIRA.</h2>
      <p className="workspace-copy">Upload portfolio images, videos and PDFs. Originals stay private while NJIRA verifies and prepares preview versions.</p>
      <div className="creator-media-upload-controls">
        {projects.length > 0 && <label>
          <span>Add this work to a portfolio project (images and videos)</span>
          <select value={projectId} disabled={busy} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">Keep in private media library</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
          </select>
        </label>}
        <label>
          <span>Select a work sample</span>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm,video/quicktime,application/pdf"
            disabled={busy}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setError("");
              setNotice("");
              setProgress(null);
            }}
          />
        </label>
        {file && projectId && getMediaType(file) === "PDF" && <p className="creator-media-hint">PDFs stay in your private media library and cannot be attached to visual portfolio projects.</p>}
        {file && <p className="creator-media-file-choice">{file.name} · {formatBytes(file.size)}</p>}
        <div className="creator-media-actions">
          <button type="button" disabled={!file || busy} onClick={startUpload}>Upload file</button>
          {pendingVideoId && <button type="button" className="creator-media-secondary" disabled={!file || busy} onClick={resumeUpload}>Resume interrupted video</button>}
          {busy && <button type="button" className="creator-media-secondary" onClick={cancelUpload}>Pause upload</button>}
        </div>
        {pendingVideoId && <p className="creator-media-hint">Interrupted video saved: <code>{pendingVideoId}</code>. Reselect the same file to resume.</p>}
        {progress && <div className="creator-media-progress" aria-live="polite">
          <div><span>Uploading</span><strong>{progress.percent}%</strong></div>
          <progress value={progress.uploadedBytes} max={progress.totalBytes}/>
          <small>{formatBytes(progress.uploadedBytes)} of {formatBytes(progress.totalBytes)}</small>
        </div>}
        {notice && <p className="creator-media-notice" role="status">{notice}</p>}
        {error && <p className="creator-media-error" role="alert">{error}</p>}
      </div>
      <div className="creator-media-library">
        <div className="creator-media-library-heading"><h3>Recent uploads</h3><span>{assets.length} shown</span></div>
        {assets.length === 0 ? <p className="workspace-copy">Your uploaded work samples will appear here.</p> : (
          <ul>
            {assets.map((asset) => <li key={asset.id}>
              <div><strong>{asset.displayName}</strong><span>{asset.type} · {formatBytes(asset.actualSizeBytes ?? asset.expectedSizeBytes)}</span></div>
              <div className="creator-media-asset-actions"><b data-status={asset.status}>{asset.status.replaceAll("_", " ")}</b><button type="button" className="creator-media-delete" disabled={busy} onClick={() => deleteAsset(asset)}>Delete</button></div>
            </li>)}
          </ul>
        )}
      </div>
      <p className="creator-media-footnote">Uploads are not public previews yet. They become eligible only after security scanning and processing, and after you choose to publish them.</p>
    </section>
  );
}
