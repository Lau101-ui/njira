"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

type Project = {
  id: string;
  title: string;
  description: string | null;
  slug: string;
  isPublished: boolean;
  media: { id: string; type: "IMAGE" | "VIDEO" | "PDF" }[];
};

export function CreatorPortfolioManager({ initialProjects, handle }: { initialProjects: Project[]; handle: string }) {
  const router = useRouter();
  const [projects, setProjects] = useState(initialProjects);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { setProjects(initialProjects); }, [initialProjects]);

  async function request(url: string, method: string, body?: unknown) {
    const response = await fetch(url, {
      method, credentials: "same-origin", cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "The portfolio change could not be saved.");
    return payload.data;
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy("create"); setError(""); setNotice("");
    try {
      const created = await request("/api/creator-portfolio/projects", "POST", { title, description });
      setProjects((current) => [{ ...created, media: [] }, ...current]);
      setTitle(""); setDescription("");
      setNotice("Project created. Select it in the upload panel to add images or video.");
      router.refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Project could not be created."); }
    finally { setBusy(""); }
  }

  async function updateProject(project: Project, patch: Record<string, unknown>) {
    if (busy) return;
    setBusy(project.id); setError(""); setNotice("");
    try {
      const updated = await request(`/api/creator-portfolio/projects/${project.id}`, "PATCH", patch);
      setProjects((current) => current.map((item) => item.id === project.id ? { ...item, ...updated } : item));
      setNotice(patch.isPublished === true ? "Project published. Its processed previews are now visible on your creator profile." :
        patch.isPublished === false ? "Project unpublished. Its previews are private again." : "Project details updated.");
      router.refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Project could not be updated."); }
    finally { setBusy(""); }
  }

  async function deleteProject(project: Project) {
    if (busy || !window.confirm(`Delete “${project.title}”? Uploaded media will remain in your private library, detached from this project.`)) return;
    setBusy(project.id); setError(""); setNotice("");
    try {
      await request(`/api/creator-portfolio/projects/${project.id}`, "DELETE");
      setProjects((current) => current.filter((item) => item.id !== project.id));
      setNotice("Project deleted. Its media remains in your private library.");
      router.refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Project could not be deleted."); }
    finally { setBusy(""); }
  }

  return <section className="workspace-panel creator-portfolio-panel">
    <p className="eyebrow">YOUR SELECTED WORK / PORTFOLIO</p>
    <h2>Build a body of work.</h2>
    <p className="workspace-copy">Group processed images and videos into projects. Publishing is explicit; only ready derivatives are shown publicly. Originals remain private.</p>
    <div className="creator-project-item-actions"><button type="button" className="creator-project-secondary" onClick={() => router.refresh()}>Refresh processing status</button></div>
    <form className="creator-project-form" onSubmit={createProject}>
      <label>Project title<input value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={100} required placeholder="e.g. A visual identity for..." /></label>
      <label>Short description<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} placeholder="What was the brief, approach or outcome?" /></label>
      <button type="submit" disabled={busy !== "" || title.trim().length < 2}>{busy === "create" ? "Creating…" : "Create project"}</button>
    </form>
    {projects.length > 0 ? <div className="creator-project-list">{projects.map((project) => {
      const readyCount = project.media.length;
      return <article className="creator-project-item" key={project.id}>
        <div className="creator-project-item-heading"><div><span>{project.isPublished ? "LIVE ON PROFILE" : "PRIVATE DRAFT"} · {readyCount} READY MEDIA</span><label>Project title<input value={project.title} maxLength={100} onChange={(event) => setProjects((current) => current.map((item) => item.id === project.id ? { ...item, title: event.target.value } : item))} /></label><label>Description<textarea rows={2} maxLength={2000} value={project.description ?? ""} onChange={(event) => setProjects((current) => current.map((item) => item.id === project.id ? { ...item, description: event.target.value } : item))} /></label></div><b>{project.isPublished ? "PUBLISHED" : "DRAFT"}</b></div>
        <div className="creator-project-item-actions">
          <button type="button" className="creator-project-secondary" disabled={busy !== "" || project.title.trim().length < 2} onClick={() => updateProject(project, { title: project.title, description: project.description ?? "" })}>Save details</button>
          {project.isPublished ? <><a href={`/creators/${handle}`} target="_blank" rel="noreferrer">View profile ↗</a><button type="button" disabled={busy !== ""} onClick={() => updateProject(project, { isPublished: true })}>Update published previews</button><button type="button" className="creator-project-secondary" disabled={busy !== ""} onClick={() => updateProject(project, { isPublished: false })}>Unpublish</button></> : <><button type="button" disabled={busy !== "" || readyCount === 0} onClick={() => updateProject(project, { isPublished: true })}>Publish project</button><button type="button" className="creator-project-secondary" disabled={busy !== ""} onClick={() => deleteProject(project)}>Delete draft</button></>}
        </div>
        {!project.isPublished && readyCount === 0 && <small>Upload and wait for at least one image or video to finish processing before publishing.</small>}
      </article>;
    })}</div> : <p className="workspace-copy">No portfolio projects yet. Create your first project above.</p>}
    {notice && <p className="creator-media-notice" role="status">{notice}</p>}
    {error && <p className="creator-media-error" role="alert">{error}</p>}
  </section>;
}
