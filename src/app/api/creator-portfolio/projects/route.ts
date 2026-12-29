import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function slugify(value: string) {
  return value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "project";
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return error("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return error("Sign in to create a portfolio project.", 401);
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, creatorProfile: { select: { id: true } } } });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return error("An active creator account is required.", 403);
  let body: unknown;
  try { body = await request.json(); } catch { return error("A valid JSON body is required.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid project details.", 400);
  const input = body as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (title.length < 2 || title.length > 100) return error("Project title must be between 2 and 100 characters.", 400);
  if (description.length > 2000) return error("Project description must be 2,000 characters or fewer.", 400);
  const slug = `${slugify(title)}-${randomBytes(3).toString("hex")}`;
  const project = await prisma.creatorPortfolioProject.create({
    data: { creatorId: user.creatorProfile.id, title, description: description || null, slug },
    select: { id: true, title: true, description: true, slug: true, isPublished: true, createdAt: true }
  });
  return NextResponse.json({ data: project }, { status: 201 });
}
