import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { validateCreatorProjectMediaCounts } from "@/server/creator-media-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function getCreator(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return { response: error("Request origin is not allowed.", 403) };
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return { response: error("Sign in to manage portfolio media.", 401) };
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return { response: error("An active creator account is required.", 403) };
  return { creatorId: user.creatorProfile.id };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = await getCreator(request);
  if ("response" in identity) return identity.response;
  const { id: projectId } = await params;
  let body: unknown;
  try { body = await request.json(); } catch { return error("A valid JSON body is required.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid media attachment request.", 400);
  const assetId = (body as Record<string, unknown>).assetId;
  if (typeof assetId !== "string" || assetId.length > 128) return error("A valid assetId is required.", 400);

  try {
    const attached = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${identity.creatorId})::bigint)`;
      const project = await tx.creatorPortfolioProject.findFirst({
        where: { id: projectId, creatorId: identity.creatorId }, select: { id: true }
      });
      if (!project) throw new Error("PROJECT_NOT_FOUND");
      const asset = await tx.creatorMediaAsset.findFirst({
        where: { id: assetId, creatorId: identity.creatorId, projectId: null, status: "READY", type: { in: ["IMAGE", "VIDEO"] } },
        select: { id: true, type: true }
      });
      if (!asset) throw new Error("ASSET_NOT_ATTACHABLE");
      const counts = await tx.creatorMediaAsset.groupBy({
        by: ["type"],
        where: {
          projectId,
          status: { in: ["INITIATED", "UPLOADED", "QUARANTINED", "SCANNING", "PROCESSING", "READY"] },
          OR: [{ status: { not: "INITIATED" } }, { uploadExpiresAt: { gt: new Date() } }]
        },
        _count: { _all: true }
      });
      const imageCount = counts.find((row) => row.type === "IMAGE")?._count._all ?? 0;
      const videoCount = counts.find((row) => row.type === "VIDEO")?._count._all ?? 0;
      const totalCount = counts.reduce((sum, row) => sum + row._count._all, 0);
      if (!validateCreatorProjectMediaCounts({ imageCount, videoCount, totalCount }).ok) throw new Error("PROJECT_MEDIA_LIMIT_REACHED");
      const last = await tx.creatorMediaAsset.aggregate({ where: { projectId }, _max: { sortOrder: true } });
      const result = await tx.creatorMediaAsset.updateMany({
        where: { id: asset.id, creatorId: identity.creatorId, projectId: null, status: "READY" },
        data: { projectId, sortOrder: (last._max.sortOrder ?? -1) + 1, visibility: "PRIVATE" }
      });
      if (result.count !== 1) throw new Error("ASSET_CHANGED");
      return { assetId: asset.id, type: asset.type };
    });
    return NextResponse.json({ data: attached }, { status: 201 });
  } catch (caught) {
    const code = caught instanceof Error ? caught.message : "";
    if (code === "PROJECT_NOT_FOUND") return error("Portfolio project not found.", 404);
    if (code === "ASSET_NOT_ATTACHABLE") return error("Only ready, unassigned images and videos can be attached.", 409);
    if (code === "PROJECT_MEDIA_LIMIT_REACHED") return error("This portfolio project has reached its media limit.", 409);
    if (code === "ASSET_CHANGED") return error("The media asset changed. Refresh and try again.", 409);
    console.error("NJIRA portfolio media attachment failed.");
    return error("The media asset could not be attached.", 500);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = await getCreator(request);
  if ("response" in identity) return identity.response;
  const { id: projectId } = await params;
  let body: unknown;
  try { body = await request.json(); } catch { return error("A valid JSON body is required.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid media ordering request.", 400);
  const assetIds = (body as Record<string, unknown>).assetIds;
  if (!Array.isArray(assetIds) || assetIds.length > 23 || !assetIds.every((id) => typeof id === "string" && id.length <= 128)
    || new Set(assetIds).size !== assetIds.length) return error("assetIds must be a unique list of up to 23 asset IDs.", 400);

  const orderedIds = assetIds as string[];
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${identity.creatorId})::bigint)`;
      const project = await tx.creatorPortfolioProject.findFirst({
        where: { id: projectId, creatorId: identity.creatorId }, select: { id: true }
      });
      if (!project) throw new Error("PROJECT_NOT_FOUND");
      const current = await tx.creatorMediaAsset.findMany({
        where: { projectId, creatorId: identity.creatorId, status: "READY", type: { in: ["IMAGE", "VIDEO"] } },
        select: { id: true }
      });
      if (current.length !== orderedIds.length || current.some((asset) => !orderedIds.includes(asset.id))) throw new Error("MEDIA_SET_CHANGED");
      for (let index = 0; index < orderedIds.length; index++) {
        await tx.creatorMediaAsset.updateMany({
          where: { id: orderedIds[index], projectId, creatorId: identity.creatorId, status: "READY" },
          data: { sortOrder: index }
        });
      }
    });
    return NextResponse.json({ data: { reordered: true, count: orderedIds.length } });
  } catch (caught) {
    const code = caught instanceof Error ? caught.message : "";
    if (code === "PROJECT_NOT_FOUND") return error("Portfolio project not found.", 404);
    if (code === "MEDIA_SET_CHANGED") return error("The project's ready media changed. Refresh before reordering.", 409);
    console.error("NJIRA portfolio media reorder failed.");
    return error("Portfolio media could not be reordered.", 500);
  }
}
