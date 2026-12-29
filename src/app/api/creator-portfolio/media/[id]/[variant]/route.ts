import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { createCreatorMediaDerivativeUrl } from "@/server/creator-media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_VARIANTS = new Set(["card", "detail", "playback", "poster", "preview"]);

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; variant: string }> }) {
  const { id, variant } = await params;
  if (!ALLOWED_VARIANTS.has(variant)) return NextResponse.json({ error: "Preview not found." }, { status: 404 });
  const asset = await prisma.creatorMediaAsset.findFirst({
    where: {
      id, status: "READY", visibility: "PUBLIC",
      project: { isPublished: true },
      creator: { user: { status: "ACTIVE" } }
    },
    select: { type: true, derivatives: { where: { variant }, select: { objectKey: true, contentType: true } } }
  });
  const derivative = asset?.derivatives[0];
  if (!asset || !derivative
    || (asset.type === "IMAGE" && !["card", "detail"].includes(variant))
    || (asset.type === "VIDEO" && !["playback", "poster"].includes(variant))
    || (asset.type === "PDF" && variant !== "preview")) {
    return NextResponse.json({ error: "Preview not found." }, { status: 404 });
  }
  try {
    const url = await createCreatorMediaDerivativeUrl(derivative.objectKey);
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Preview is temporarily unavailable." }, { status: 503 });
  }
}
