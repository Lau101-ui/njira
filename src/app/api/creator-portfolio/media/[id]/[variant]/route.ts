import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { createCreatorMediaDerivativeUrl } from "@/server/creator-media-storage";
import { canServeCreatorMediaDerivative } from "@/server/creator-media-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; variant: string }> }) {
  const { id, variant } = await params;
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: { id },
    select: {
      type: true, status: true, visibility: true,
      project: { select: { isPublished: true } },
      creator: { select: { user: { select: { status: true } } } },
      derivatives: { where: { variant }, select: { objectKey: true, contentType: true } }
    }
  });
  const derivative = asset?.derivatives[0];
  if (!asset || !derivative || !canServeCreatorMediaDerivative({
    status: asset.status,
    visibility: asset.visibility,
    projectPublished: asset.project?.isPublished === true,
    creatorActive: asset.creator.user.status === "ACTIVE",
    type: asset.type,
    variant
  })) {
    return NextResponse.json({ error: "Preview not found." }, { status: 404 });
  }
  try {
    const url = await createCreatorMediaDerivativeUrl(derivative.objectKey);
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Preview is temporarily unavailable." }, { status: 503 });
  }
}
