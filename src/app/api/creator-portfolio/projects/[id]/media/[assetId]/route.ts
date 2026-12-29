import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string; assetId: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) return error("Request origin is not allowed.", 403);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return error("Sign in to manage portfolio media.", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { status: true, creatorProfile: { select: { id: true } } }
  });
  if (!user || user.status !== "ACTIVE" || !user.creatorProfile) return error("An active creator account is required.", 403);
  const { id: projectId, assetId } = await params;
  const detached = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${user.creatorProfile!.id})::bigint)`;
    return tx.creatorMediaAsset.updateMany({
      where: { id: assetId, projectId, creatorId: user.creatorProfile!.id, status: { not: "DELETED" } },
      data: { projectId: null, visibility: "PRIVATE", sortOrder: 0 }
    });
  });
  if (detached.count !== 1) return error("Media asset was not found in this project.", 404);
  return NextResponse.json({ data: { assetId, detached: true, visibility: "PRIVATE" } });
}
