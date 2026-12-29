import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { SignOutButton } from "@/components/sign-out-button";
import { WorkspaceActions } from "@/components/workspace-actions";
import { CreatorProfileEditor } from "@/components/creator-profile-editor";
import { PublishBriefButton } from "@/components/publish-brief-button";
import { ProposalDecisionButton } from "@/components/proposal-decision-button";
import { MilestonePlanForm } from "@/components/milestone-plan-form";
import { MilestoneActionButton } from "@/components/milestone-action-button";
import { MilestoneDeliveryPanel } from "@/components/milestone-delivery-panel";
import { CreatorMediaUploader } from "@/components/creator-media-uploader";
import { CreatorPortfolioManager } from "@/components/creator-portfolio-manager";
import { getCreatorMediaStorageUsage } from "@/server/creator-media-quota";
import { CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES } from "@/server/creator-media-policy.mjs";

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
        listings: { where: { status: "DRAFT" }, select: { id: true } },
        mediaAssets: { where: { status: { not: "DELETED" } }, orderBy: { createdAt: "desc" }, take: 12, select: {
          id: true, type: true, status: true, displayName: true, expectedSizeBytes: true, actualSizeBytes: true, createdAt: true
        } },
        portfolioProjects: { orderBy: { createdAt: "desc" }, select: {
          id: true, title: true, description: true, slug: true, isPublished: true,
          media: { where: { status: "READY", type: { in: ["IMAGE", "VIDEO"] } }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, type: true, displayName: true, sortOrder: true } }
        } },
        proposals: { orderBy: { createdAt: "desc" }, select: {
          id: true, coverMessage: true, amount: true, currency: true, estimatedDays: true, status: true, createdAt: true,
          milestones: { orderBy: { createdAt: "asc" }, select: {
            id: true, title: true, description: true, amount: true, currency: true, dueAt: true, status: true,
            submissions: { orderBy: { revision: "desc" }, select: { id: true, revision: true, note: true, reviewNote: true, createdAt: true, files: { select: { id: true, originalName: true, contentType: true, sizeBytes: true } } } }
          } },
          brief: { select: { id: true, title: true, status: true, client: { select: { clientProfile: { select: { displayName: true, company: true } } } } } }
        } }
      } },
      clientProfile: { select: { id: true, displayName: true, company: true, city: true } },
      briefs: { orderBy: { updatedAt: "desc" }, select: {
        id: true, title: true, description: true, budgetMin: true, budgetMax: true, currency: true, createdAt: true, status: true,
        proposals: { orderBy: { createdAt: "desc" }, select: {
          id: true, coverMessage: true, amount: true, currency: true, estimatedDays: true, status: true, createdAt: true,
          milestones: { orderBy: { createdAt: "asc" }, select: {
            id: true, title: true, description: true, amount: true, currency: true, dueAt: true, status: true,
            submissions: { orderBy: { revision: "desc" }, select: { id: true, revision: true, note: true, reviewNote: true, createdAt: true, files: { select: { id: true, originalName: true, contentType: true, sizeBytes: true } } } }
          } },
          creator: { select: { displayName: true, handle: true, headline: true, city: true, isVerified: true } }
        } }
      } }
    }
  });
  if (!user || user.status !== "ACTIVE") redirect("/login");
  const creatorMediaUsage = user.creatorProfile ? await prisma.$transaction((tx) => getCreatorMediaStorageUsage(tx, user.creatorProfile!.id)) : null;
  const availableCreatorMedia = user.creatorProfile ? await prisma.creatorMediaAsset.findMany({
    where: { creatorId: user.creatorProfile.id, projectId: null, status: "READY", type: { in: ["IMAGE", "VIDEO"] } },
    orderBy: { createdAt: "desc" }, take: 50, select: { id: true, type: true, displayName: true }
  }) : [];
  if (!user.creatorProfile && !user.clientProfile) redirect("/onboarding");
  const creator = Boolean(user.creatorProfile);
  const profile = user.creatorProfile ?? user.clientProfile;
  const detail = user.creatorProfile ? "@" + user.creatorProfile.handle : (user.clientProfile?.company || "Client profile");
  const drafts = creator ? user.creatorProfile?.listings.length ?? 0 : user.briefs.filter((brief) => brief.status === "DRAFT").length;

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
      {user.creatorProfile && <CreatorPortfolioManager
        handle={user.creatorProfile.handle}
        initialProjects={user.creatorProfile.portfolioProjects}
        availableMedia={availableCreatorMedia}
        storageUsageBytes={Number(creatorMediaUsage?.usedBytes ?? 0n)}
        storageLimitBytes={CREATOR_MEDIA_ACCOUNT_STORAGE_LIMIT_BYTES}
      />}
      {user.creatorProfile && <CreatorMediaUploader
        projects={user.creatorProfile.portfolioProjects.map(({ id, title }) => ({ id, title }))}
        assets={user.creatorProfile.mediaAssets.map((asset) => ({
          ...asset,
          expectedSizeBytes: Number(asset.expectedSizeBytes),
          actualSizeBytes: asset.actualSizeBytes === null ? null : Number(asset.actualSizeBytes),
          createdAt: asset.createdAt.toISOString()
        }))}
      />}
      {!creator && user.briefs.length > 0 && <section className="workspace-panel brief-drafts-panel"><p className="eyebrow">YOUR PROJECTS</p><h2>Briefs and responses.</h2><p className="workspace-copy">Drafts are private. Published briefs are visible to creators, and only you can review proposals sent to your projects.</p><div className="brief-draft-list">{user.briefs.map((brief) => <article className="brief-draft-row" key={brief.id}><div><span>{new Date(brief.createdAt).toLocaleDateString("en-MW",{day:"numeric",month:"short",year:"numeric"})} · {brief.proposals.length} proposal{brief.proposals.length===1?"":"s"}</span><h3>{brief.title}</h3><p>{brief.description.length > 150 ? brief.description.slice(0,147).trimEnd()+"…" : brief.description}</p><div className="proposal-review-list">{brief.proposals.map((proposal) => <div className="proposal-review-item" key={proposal.id}><div><strong>{proposal.creator.displayName}</strong>{proposal.creator.isVerified && <span className="verified-mark"> VERIFIED</span>}<p>{proposal.creator.headline || proposal.creator.city || "NJIRA creator"} · @{proposal.creator.handle}</p><p className="proposal-message">{proposal.coverMessage}</p></div><aside><strong>{Number(proposal.amount).toLocaleString("en-MW")} {proposal.currency}</strong><span>{proposal.estimatedDays ? proposal.estimatedDays+" days" : "Timeline not stated"}</span><b>{proposal.status}</b>{(proposal.status==="SUBMITTED"||proposal.status==="SHORTLISTED") && <div className="proposal-decision-actions"><ProposalDecisionButton proposalId={proposal.id} action="SHORTLIST" label="Shortlist"/><ProposalDecisionButton proposalId={proposal.id} action="DECLINE" label="Decline"/><ProposalDecisionButton proposalId={proposal.id} action="ACCEPT" label="Accept proposal"/></div>}</aside>{proposal.status === "ACCEPTED" && (proposal.milestones.length ? <div className="milestone-list">{proposal.milestones.map((milestone) => <article className="milestone-item" key={milestone.id}><div><strong>{milestone.title}</strong>{milestone.description && <p>{milestone.description}</p>}<span>{milestone.dueAt ? "Due " + new Date(milestone.dueAt).toLocaleDateString("en-MW",{day:"numeric",month:"short",year:"numeric"}) : "No due date"}</span></div><aside><b>{Number(milestone.amount).toLocaleString("en-MW")} {milestone.currency}</b><strong>{milestone.status}</strong>{milestone.status === "SUBMITTED" && <><MilestoneActionButton milestoneId={milestone.id} action="APPROVE" label="Approve"/><MilestoneActionButton milestoneId={milestone.id} action="REQUEST_REVISION" label="Request changes"/></>}</aside><MilestoneDeliveryPanel milestoneId={milestone.id} canUpload={false} submissions={milestone.submissions}/></article>)}</div> : <MilestonePlanForm proposalId={proposal.id} totalAmount={Number(proposal.amount)} currency={proposal.currency}/>)} </div>)}</div></div><div className="brief-draft-meta"><strong>{brief.status}</strong><span>{brief.budgetMin != null || brief.budgetMax != null ? [brief.budgetMin != null ? Number(brief.budgetMin).toLocaleString("en-MW") : "—", brief.budgetMax != null ? Number(brief.budgetMax).toLocaleString("en-MW") : "—"].join(" – ")+" "+brief.currency : "Budget not set"}</span>{brief.status==="DRAFT" && <PublishBriefButton briefId={brief.id}/>}</div></article>)}</div></section>}
      {creator && user.creatorProfile && (
        <section className="workspace-panel brief-drafts-panel">
          <p className="eyebrow">YOUR PROPOSALS</p>
          <h2>Work you have pitched.</h2>
          {user.creatorProfile.proposals.length === 0 ? (
            <p className="workspace-copy">Your submitted proposals will appear here.</p>
          ) : (
            <div className="brief-draft-list">
              {user.creatorProfile.proposals.map((proposal) => (
                <article className="brief-draft-row" key={proposal.id}>
                  <div>
                    <span>{new Date(proposal.createdAt).toLocaleDateString("en-MW", { day: "numeric", month: "short", year: "numeric" })} · {proposal.brief.status}</span>
                    <h3>{proposal.brief.title}</h3>
                    <p>{proposal.coverMessage}</p>
                    <p>Client: {proposal.brief.client.clientProfile?.company || proposal.brief.client.clientProfile?.displayName || "NJIRA client"}</p>
                  </div>
                  <div className="brief-draft-meta">
                    <strong>{proposal.status}</strong>
                    <span>{Number(proposal.amount).toLocaleString("en-MW")} {proposal.currency}</span>
                    <span>{proposal.estimatedDays ? proposal.estimatedDays + " days" : "Timeline not stated"}</span>
                  </div>
                  {proposal.status === "ACCEPTED" && proposal.milestones.length > 0 && (
                    <div className="milestone-list">
                      {proposal.milestones.map((milestone) => (
                        <article className="milestone-item" key={milestone.id}>
                          <div>
                            <strong>{milestone.title}</strong>
                            {milestone.description && <p>{milestone.description}</p>}
                            <span>{milestone.dueAt ? "Due " + new Date(milestone.dueAt).toLocaleDateString("en-MW", { day: "numeric", month: "short", year: "numeric" }) : "No due date"}</span>
                          </div>
                          <aside>
                            <b>{Number(milestone.amount).toLocaleString("en-MW")} {milestone.currency}</b>
                            <strong>{milestone.status}</strong>
                            {milestone.status === "PENDING" && <MilestoneActionButton milestoneId={milestone.id} action="START" label="Start work" />}
                            
                          </aside>
                          <MilestoneDeliveryPanel milestoneId={milestone.id} canUpload={milestone.status === "IN_PROGRESS"} submissions={milestone.submissions}/>
                        </article>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}
      <WorkspaceActions creator={creator}/>
      <p className="workspace-footnote">Accepted projects support versioned file submissions, client review notes and milestone sign-off when private storage and malware scanning are configured. Approval records sign-off only; it does not release funds. NJIRA does not currently collect project payments or provide escrow.</p>
    </section>
  </main>;
}
