import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { SignOutButton } from "@/components/sign-out-button";
import { WorkspaceActions } from "@/components/workspace-actions";
import { CreatorProfileEditor } from "@/components/creator-profile-editor";
import { PublishBriefButton } from "@/components/publish-brief-button";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) redirect("/login");
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      name: true, status: true,
      creatorProfile: { select: {
        id: true, displayName: true, handle: true, city: true, headline: true, bio: true, website: true, acceptingWork: true,
        listings: { where: { status: "DRAFT" }, select: { id: true } }
      } },
      clientProfile: { select: { id: true, displayName: true, company: true, city: true } },
      briefs: { where: { status: "DRAFT" }, orderBy: { updatedAt: "desc" }, select: { id: true, title: true, description: true, budgetMin: true, budgetMax: true, currency: true, createdAt: true } }
    }
  });
  if (!user || user.status !== "ACTIVE") redirect("/login");
  if (!user.creatorProfile && !user.clientProfile) redirect("/onboarding");
  const creator = Boolean(user.creatorProfile);
  const profile = user.creatorProfile ?? user.clientProfile;
  const detail = user.creatorProfile ? "@" + user.creatorProfile.handle : (user.clientProfile?.company || "Client profile");
  const drafts = creator ? user.creatorProfile?.listings.length ?? 0 : user.briefs.length;

  return <main className="account-shell">
    <header className="onboarding-top"><Link className="auth-wordmark" href="/">NJIRA<span>®</span></Link><SignOutButton /></header>
    <section className="account-content account-content-wide">
      <p className="eyebrow">YOUR NJIRA WORKSPACE / {creator ? "CREATOR" : "CLIENT"}</p>
      <h1>Make room<br/><em>for the work.</em></h1>
      <p className="auth-form-intro">{profile?.displayName ?? user.name} · {profile?.city || "Malawi"} · {detail}</p>
      <div className="workspace-overview">
        <div><span>ACCOUNT</span><strong>ACTIVE</strong></div>
        <div><span>PRIVATE DRAFTS</span><strong>{drafts.toString().padStart(2, "0")}</strong></div>
        <div><span>VISIBILITY</span><strong>{creator ? "PROFILE + LISTINGS" : "PRIVATE"}</strong></div>
      </div>
      {user.creatorProfile && <CreatorProfileEditor profile={user.creatorProfile}/>}
      {!creator && user.briefs.length > 0 && <section className="workspace-panel brief-drafts-panel"><p className="eyebrow">YOUR PROJECTS / PRIVATE DRAFTS</p><h2>Briefs in progress.</h2><p className="workspace-copy">These briefs are visible only to you. Review each brief before publishing. Published briefs appear on the public project board and can receive creator proposals.</p><div className="brief-draft-list">{user.briefs.map((brief) => <article className="brief-draft-row" key={brief.id}><div><span>{new Date(brief.createdAt).toLocaleDateString("en-MW",{day:"numeric",month:"short",year:"numeric"})}</span><h3>{brief.title}</h3><p>{brief.description.length > 150 ? brief.description.slice(0,147).trimEnd()+"…" : brief.description}</p></div><div className="brief-draft-meta"><strong>DRAFT</strong><span>{brief.budgetMin != null || brief.budgetMax != null ? [brief.budgetMin != null ? Number(brief.budgetMin).toLocaleString("en-MW") : "—", brief.budgetMax != null ? Number(brief.budgetMax).toLocaleString("en-MW") : "—"].join(" – ")+" "+brief.currency : "Budget not set"}</span><PublishBriefButton briefId={brief.id}/></div></article>)}</div></section>}
      <WorkspaceActions creator={creator}/>
      <p className="workspace-footnote">Service and brief drafts remain private. Public profile edits update your creator page immediately. Public project discovery and proposal submission are available for published briefs. Client proposal review, portfolio media uploads, moderation and payments remain in development.</p>
    </section>
  </main>;
}
