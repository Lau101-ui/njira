import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 });

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to create a delivery plan." }, { status: 401 });

  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, clientProfile: { select: { id: true } } } });
  if (!user || user.status !== "ACTIVE" || !user.clientProfile) return NextResponse.json({ error: "An active client profile is required." }, { status: 403 });

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  const raw = body && typeof body === "object" && "milestones" in body ? (body as { milestones?: unknown }).milestones : null;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return NextResponse.json({ error: "Add between 1 and 10 milestones." }, { status: 400 });

  const milestones: { title: string; description: string | null; amount: number; dueAt: Date | null }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return NextResponse.json({ error: "Each milestone must be an object." }, { status: 400 });
    const value = item as Record<string, unknown>;
    const title = typeof value.title === "string" ? value.title.trim() : "";
    const description = typeof value.description === "string" ? value.description.trim() : "";
    const amount = typeof value.amount === "number" ? value.amount : Number(value.amount);
    const dueAt = value.dueAt ? new Date(String(value.dueAt)) : null;
    if (title.length < 3 || title.length > 100 || description.length > 1000 || !Number.isFinite(amount) || amount <= 0 || amount > 999999999999) {
      return NextResponse.json({ error: "Each milestone needs a title and a valid positive amount." }, { status: 400 });
    }
    if (dueAt && (!Number.isFinite(dueAt.getTime()) || dueAt.getTime() < Date.now() - 86400000)) {
      return NextResponse.json({ error: "Milestone dates must be valid and not in the past." }, { status: 400 });
    }
    milestones.push({ title, description: description || null, amount: Math.round(amount * 100) / 100, dueAt });
  }

  const { id } = await params;
  const proposal = await prisma.proposal.findFirst({
    where: { id, brief: { clientId: session.user.id, status: "AWARDED" }, status: "ACCEPTED" },
    select: { id: true, amount: true, currency: true, milestones: { select: { id: true }, take: 1 } }
  });
  if (!proposal) return NextResponse.json({ error: "Accepted project proposal not found." }, { status: 404 });
  if (proposal.milestones.length) return NextResponse.json({ error: "A delivery plan already exists. Contact support if it needs correction." }, { status: 409 });

  const total = Math.round(milestones.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  if (Math.abs(total - Number(proposal.amount)) > 0.009) {
    return NextResponse.json({ error: "Milestone amounts must add up exactly to the accepted proposal amount." }, { status: 400 });
  }

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.milestone.count({ where: { proposalId: id } });
      if (existing) throw new Error("PLAN_EXISTS");
      await tx.milestone.createMany({
        data: milestones.map((item) => ({ proposalId: id, title: item.title, description: item.description, amount: item.amount, currency: proposal.currency, dueAt: item.dueAt, status: "PENDING" }))
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "PLAN_EXISTS") return NextResponse.json({ error: "A delivery plan already exists." }, { status: 409 });
    return NextResponse.json({ error: "Could not save the delivery plan." }, { status: 500 });
  }

  return NextResponse.json({ data: { proposalId: id, milestoneCount: milestones.length, total, currency: proposal.currency } }, { status: 201 });
}
