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
  if (!["START", "SUBMIT", "APPROVE", "REQUEST_REVISION"].includes(String(action))) return NextResponse.json({ error: "Choose a valid milestone action." }, { status: 400 });

  const { id } = await params;
  const milestone = await prisma.milestone.findUnique({
    where: { id },
    select: {
      id: true, status: true, proposalId: true,
      proposal: { select: { status: true, creatorUserId: true, brief: { select: { clientId: true, status: true } } } }
    }
  });
  if (!milestone?.proposal || milestone.proposal.status !== "ACCEPTED" || milestone.proposal.brief.status !== "AWARDED") {
    return NextResponse.json({ error: "Active accepted project not found." }, { status: 404 });
  }

  const creatorAction = action === "START" || action === "SUBMIT";
  const ownsSide = creatorAction
    ? milestone.proposal.creatorUserId === session.user.id
    : milestone.proposal.brief.clientId === session.user.id;
  if (!ownsSide) return NextResponse.json({ error: "You do not have permission to update this milestone." }, { status: 403 });

  const transitions = {
    START: { from: "PENDING" as const, to: "IN_PROGRESS" as const },
    SUBMIT: { from: "IN_PROGRESS" as const, to: "SUBMITTED" as const },
    APPROVE: { from: "SUBMITTED" as const, to: "APPROVED" as const },
    REQUEST_REVISION: { from: "SUBMITTED" as const, to: "IN_PROGRESS" as const }
  } as const;
  const transition = transitions[action as keyof typeof transitions];
  if (milestone.status !== transition.from) return NextResponse.json({ error: "This milestone has changed. Refresh before trying again." }, { status: 409 });

  const updated = await prisma.milestone.updateMany({ where: { id, status: transition.from }, data: { status: transition.to } });
  if (updated.count !== 1) return NextResponse.json({ error: "This milestone changed. Refresh and try again." }, { status: 409 });

  return NextResponse.json({ data: { id, status: transition.to } });
}
