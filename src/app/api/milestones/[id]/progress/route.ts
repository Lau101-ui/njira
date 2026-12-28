import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 });
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to update this milestone." }, { status: 401 });
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true } });
  if (!user || user.status !== "ACTIVE") return NextResponse.json({ error: "An active account is required." }, { status: 403 });

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  const action = body && typeof body === "object" && "action" in body ? (body as { action?: unknown }).action : null;
  const noteValue = body && typeof body === "object" && "note" in body ? (body as { note?: unknown }).note : "";
  const note = typeof noteValue === "string" ? noteValue.trim() : "";
  if (!["START", "APPROVE", "REQUEST_REVISION"].includes(String(action))) return NextResponse.json({ error: "Choose a valid milestone action." }, { status: 400 });
  if (action === "REQUEST_REVISION" && (note.length < 10 || note.length > 2000)) return NextResponse.json({ error: "Explain the requested changes in 10–2,000 characters." }, { status: 400 });

  const { id } = await params;
  const milestone = await prisma.milestone.findUnique({
    where: { id },
    select: { id: true, status: true, proposal: { select: {
      status: true, creatorUserId: true, brief: { select: { clientId: true, status: true } }
    } } }
  });
  if (!milestone?.proposal || milestone.proposal.status !== "ACCEPTED" || milestone.proposal.brief.status !== "AWARDED") {
    return NextResponse.json({ error: "Active accepted project not found." }, { status: 404 });
  }

  if (action === "START") {
    if (milestone.proposal.creatorUserId !== session.user.id) return NextResponse.json({ error: "Only the assigned creator can start this milestone." }, { status: 403 });
    if (milestone.status !== "PENDING") return NextResponse.json({ error: "This milestone has changed. Refresh before trying again." }, { status: 409 });
    const updated = await prisma.milestone.updateMany({ where: { id, status: "PENDING" }, data: { status: "IN_PROGRESS" } });
    if (updated.count !== 1) return NextResponse.json({ error: "This milestone changed. Refresh and try again." }, { status: 409 });
    return NextResponse.json({ data: { id, status: "IN_PROGRESS" } });
  }

  if (milestone.proposal.brief.clientId !== session.user.id) return NextResponse.json({ error: "Only the client who owns this project can review delivery." }, { status: 403 });
  if (milestone.status !== "SUBMITTED") return NextResponse.json({ error: "There is no submitted delivery awaiting review." }, { status: 409 });
  const latest = await prisma.milestoneSubmission.findFirst({ where: { milestoneId: id }, orderBy: { revision: "desc" }, select: { id: true } });
  if (!latest) return NextResponse.json({ error: "The submitted delivery record is missing." }, { status: 409 });

  const nextStatus = action === "APPROVE" ? "APPROVED" : "IN_PROGRESS";
  try {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.milestone.updateMany({ where: { id, status: "SUBMITTED" }, data: { status: nextStatus } });
      if (changed.count !== 1) throw new Error("MILESTONE_STATE_CHANGED");
      await tx.milestoneSubmission.update({
        where: { id: latest.id },
        data: { reviewNote: note || null, reviewedAt: new Date(), reviewedByUserId: session.user.id }
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "MILESTONE_STATE_CHANGED") return NextResponse.json({ error: "This milestone changed. Refresh and try again." }, { status: 409 });
    return NextResponse.json({ error: "Could not save the milestone review." }, { status: 500 });
  }
  return NextResponse.json({ data: { id, status: nextStatus } });
}
