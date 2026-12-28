import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";

type Decision = "SHORTLIST" | "ACCEPT" | "DECLINE";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 });

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to manage proposals." }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, clientProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.clientProfile) return NextResponse.json({ error: "An active client profile is required." }, { status: 403 });

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  const action = body && typeof body === "object" && "action" in body ? (body as { action?: unknown }).action : null;
  if (action !== "SHORTLIST" && action !== "ACCEPT" && action !== "DECLINE") return NextResponse.json({ error: "Choose a valid proposal decision." }, { status: 400 });

  const { id } = await params;
  const proposal = await prisma.proposal.findFirst({
    where: { id, brief: { clientId: session.user.id } },
    select: { id: true, status: true, briefId: true, brief: { select: { status: true } } }
  });
  if (!proposal) return NextResponse.json({ error: "Proposal not found." }, { status: 404 });
  if (proposal.brief.status !== "OPEN" && proposal.brief.status !== "REVIEWING") return NextResponse.json({ error: "This project is no longer accepting proposal decisions." }, { status: 409 });
  if (proposal.status !== "SUBMITTED" && proposal.status !== "SHORTLISTED") return NextResponse.json({ error: "This proposal has already been decided or withdrawn." }, { status: 409 });

  if (action === "SHORTLIST") {
    const updated = await prisma.proposal.updateMany({ where: { id, status: "SUBMITTED" }, data: { status: "SHORTLISTED" } });
    if (updated.count !== 1) return NextResponse.json({ error: "The proposal changed. Refresh and try again." }, { status: 409 });
    await prisma.brief.updateMany({ where: { id: proposal.briefId, status: "OPEN" }, data: { status: "REVIEWING" } });
    return NextResponse.json({ data: { id, status: "SHORTLISTED" } });
  }

  if (action === "DECLINE") {
    const updated = await prisma.proposal.updateMany({ where: { id, status: { in: ["SUBMITTED", "SHORTLISTED"] } }, data: { status: "DECLINED" } });
    if (updated.count !== 1) return NextResponse.json({ error: "The proposal changed. Refresh and try again." }, { status: 409 });
    return NextResponse.json({ data: { id, status: "DECLINED" } });
  }

  try {
    await prisma.$transaction(async (tx) => {
      const briefUpdate = await tx.brief.updateMany({
        where: { id: proposal.briefId, clientId: session.user.id, status: { in: ["OPEN", "REVIEWING"] } },
        data: { status: "AWARDED" }
      });
      if (briefUpdate.count !== 1) throw new Error("BRIEF_ALREADY_AWARDED");
      const proposalUpdate = await tx.proposal.updateMany({
        where: { id, briefId: proposal.briefId, status: { in: ["SUBMITTED", "SHORTLISTED"] } },
        data: { status: "ACCEPTED" }
      });
      if (proposalUpdate.count !== 1) throw new Error("PROPOSAL_ALREADY_DECIDED");
      await tx.proposal.updateMany({
        where: { briefId: proposal.briefId, id: { not: id }, status: { in: ["SUBMITTED", "SHORTLISTED"] } },
        data: { status: "DECLINED" }
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "BRIEF_ALREADY_AWARDED" || message === "PROPOSAL_ALREADY_DECIDED") return NextResponse.json({ error: "This project or proposal has already changed. Refresh the workspace." }, { status: 409 });
    return NextResponse.json({ error: "We could not accept this proposal. Please try again." }, { status: 500 });
  }

  return NextResponse.json({ data: { id, status: "ACCEPTED", briefStatus: "AWARDED" } });
}
