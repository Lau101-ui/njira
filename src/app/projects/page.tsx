import Link from "next/link";
import { prisma } from "@/server/db";
import { ProjectProposalForm } from "@/components/project-proposal-form";

export const dynamic = "force-dynamic";
type SearchParams = Promise<{ q?: string; budget?: string }>;

export default async function ProjectsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const budget = ["under-100k","100k-500k","over-500k"].includes(params.budget || "") ? params.budget! : "";
  const budgetFilter = budget === "under-100k" ? { budgetMax: { lte: 100000 } } : budget === "100k-500k" ? { budgetMin: { gte: 100000 }, budgetMax: { lte: 500000 } } : budget === "over-500k" ? { budgetMin: { gte: 500000 } } : {};
  const projects = process.env.DATABASE_URL ? await prisma.brief.findMany({
    where: { status: "OPEN", client: { status: "ACTIVE", clientProfile: { isNot: null } },
      ...(query ? { OR: [{ title: { contains: query, mode: "insensitive" } }, { description: { contains: query, mode: "insensitive" } }, { client: { clientProfile: { is: { city: { contains: query, mode: "insensitive" } } } } }] } : {}), ...budgetFilter },
    orderBy: { createdAt: "desc" }, take: 60,
    select: { id: true, title: true, description: true, budgetMin: true, budgetMax: true, currency: true, deadline: true, createdAt: true,
      client: { select: { clientProfile: { select: { displayName: true, company: true, city: true } } } },
      _count: { select: { proposals: true } } }
  }).catch(() => []) : [];

  return <main className="projects-page">
    <header className="tools-topbar"><Link className="wordmark" href="/">NJIRA<span>®</span></Link><span className="tools-topbar-note">OPEN CALLS / CREATIVE WORK</span><Link className="tools-back-link" href="/account">Your workspace ↗</Link></header>
    <section className="projects-hero"><p className="eyebrow">PROJECTS / OPEN BRIEFS</p><h1>Find work<br/><em>worth doing.</em></h1><p>Real project briefs from clients looking for creative talent. Read the brief, understand the scope and send a considered proposal.</p><div className="projects-hero-note"><span>{String(projects.length).padStart(2,"0")}</span><small>OPEN PROJECTS<br/>CURRENTLY LISTED</small></div></section>
    <section className="projects-discovery"><form className="creator-search project-search" action="/projects" method="get" role="search"><label htmlFor="project-query">Search open projects</label><div><input id="project-query" name="q" type="search" maxLength={80} placeholder="Search by project, skill or city…" defaultValue={query}/><select name="budget" defaultValue={budget} aria-label="Filter by budget"><option value="">Any budget</option><option value="under-100k">Under MWK 100,000</option><option value="100k-500k">MWK 100,000–500,000</option><option value="over-500k">Over MWK 500,000</option></select><button type="submit">Find work <span>↗</span></button></div></form><div className="projects-results-label"><span>{query ? "MATCHING OPEN BRIEFS" : "RECENT OPPORTUNITIES"}</span><span>NEWEST FIRST / MAX 60</span></div></section>
    <section className="projects-list">{projects.length ? projects.map((project,index)=><article className="project-entry" key={project.id}>
      <div className="project-entry-index"><span>{String(index+1).padStart(2,"0")}</span><span>OPEN CALL</span></div>
      <div className="project-entry-main"><h2>{project.title}</h2><p>{project.description.length > 520 ? project.description.slice(0,517).trimEnd()+"…" : project.description}</p><div className="project-entry-client"><span>POSTED BY</span><strong>{project.client.clientProfile?.company || project.client.clientProfile?.displayName || "NJIRA client"}</strong>{project.client.clientProfile?.city && <span>· {project.client.clientProfile.city}</span>}</div></div>
      <aside className="project-entry-aside"><strong>{project.budgetMin != null || project.budgetMax != null ? [project.budgetMin != null ? Number(project.budgetMin).toLocaleString("en-MW") : "—",project.budgetMax != null ? Number(project.budgetMax).toLocaleString("en-MW") : "—"].join(" – ") : "Open budget"}</strong><span>{project.currency}</span><small>{project.deadline ? "DEADLINE "+new Date(project.deadline).toLocaleDateString("en-MW",{day:"numeric",month:"short",year:"numeric"}) : "DEADLINE FLEXIBLE"}</small><small>{project._count.proposals} {project._count.proposals===1?"PROPOSAL":"PROPOSALS"}</small><ProjectProposalForm briefId={project.id}/></aside>
    </article>) : <div className="projects-empty"><span>NO OPEN PROJECTS FOUND</span><h2>The next brief<br/><em>hasn&apos;t landed yet.</em></h2><p>Try a broader search or check back as clients publish new opportunities. Private drafts are never shown here.</p><Link href="/creators">Explore the creative network ↗</Link></div>}</section>
    <footer className="tools-footer"><Link className="wordmark" href="/">NJIRA<span>®</span></Link><p>CREATIVE WORK, WITH A CLEARER WAY FORWARD.</p><span>© {new Date().getFullYear()} NJIRA</span></footer>
  </main>;
}
