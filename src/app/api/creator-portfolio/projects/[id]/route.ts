import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { canPublishCreatorPortfolioProject } from "@/server/creator-media-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return error("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return error("Sign in to manage portfolio projects.", 401);
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, creatorProfile: { select: { id: true } } } });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return error("An active creator account is required.", 403);
  const { id } = await params;
  const project = await prisma.creatorPortfolioProject.findFirst({
    where: { id, creatorId: user.creatorProfile.id },
    select: { id: true, isPublished: true }
  });
  if (!project) return error("Portfolio project not found.", 404);
  let body: unknown;
  try { body = await request.json(); } catch { return error("A valid JSON body is required.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid project update.", 400);
  const input = body as Record<string, unknown>;
  const data: { title?: string; description?: string | null; isPublished?: boolean; publishedAt?: Date | null } = {};
  if (input.title !== undefined) {
    if (typeof input.title !== "string" || input.title.trim().length < 2 || input.title.trim().length > 100) return error("Project title must be between 2 and 100 characters.", 400);
    data.title = input.title.trim();
  }
  if (input.description !== undefined) {
    if (typeof input.description !== "string" || input.description.trim().length > 2000) return error("Project description must be 2,000 characters or fewer.", 400);
    data.description = input.description.trim() || null;
  }
  if (input.isPublished !== undefined) {
    if (typeof input.isPublished !== "boolean") return error("isPublished must be a boolean.", 400);
    if (input.isPublished) {
      const readyCount = await prisma.creatorMediaAsset.count({
        where: { projectId: id, creatorId: user.creatorProfile.id, status: "READY", type: { in: ["IMAGE", "VIDEO"] } }
      });
      if (!canPublishCreatorPortfolioProject({ readyMediaCount: readyCount })) return error("Add at least one fully processed image or video before publishing this project.", 409);
      data.isPublished = true;
      data.publishedAt = project.isPublished ? undefined : new Date();
    } else {
      data.isPublished = false;
      data.publishedAt = null;
    }
  }
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.creatorPortfolioProject.update({
      where: { id }, data,
      select: { id: true, title: true, description: true, slug: true, isPublished: true, publishedAt: true }
    });
    if (data.isPublished === true) {
      await tx.creatorMediaAsset.updateMany({
        where: { projectId: id, creatorId: user.creatorProfile!.id, status: "READY", type: { in: ["IMAGE", "VIDEO"] } },
        data: { visibility: "PUBLIC" }
      });
    } else if (data.isPublished === false) {
      await tx.creatorMediaAsset.updateMany({
        where: { projectId: id, creatorId: user.creatorProfile!.id },
        data: { visibility: "PRIVATE" }
      });
    }
    return result;
  });
  return NextResponse.json({ data: updated });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return error("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return error("Sign in to manage portfolio projects.", 401);
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true, creatorProfile: { select: { id: true } } } });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return error("An active creator account is required.", 403);
  const { id } = await params;
  const project = await prisma.creatorPortfolioProject.findFirst({
    where: { id, creatorId: user.creatorProfile.id }, select: { id: true, isPublished: true }
  });
  if (!project) return error("Portfolio project not found.", 404);
  if (project.isPublished) return error("Unpublish this project before deleting it.", 409);
  const deleted = await prisma.creatorPortfolioProject.deleteMany({
    where: { id, creatorId: user.creatorProfile.id, isPublished: false }
  });
  if (deleted.count !== 1) return error("The project changed. Refresh before trying again.", 409);
  return NextResponse.json({ data: { deleted: true } });
}
