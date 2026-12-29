import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { createDeliveryDownloadUrl, deliveryStorageEnabled } from "@/server/delivery-storage";
import { evaluateDeliveryFileAccess } from "@/server/delivery-access.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to access this delivery file." }, { status: 401 });
  if (!deliveryStorageEnabled()) return NextResponse.json({ error: "Project delivery storage is unavailable." }, { status: 503 });
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true } });
  if (!user || user.status !== "ACTIVE") return NextResponse.json({ error: "An active account is required." }, { status: 403 });

  const { id } = await params;
  const file = await prisma.milestoneDeliveryFile.findUnique({
    where: { id },
    select: {
      objectKey: true, originalName: true, scanStatus: true,
      submission: {
        select: {
          milestone: {
            select: {
              proposal: {
                select: {
                  creatorUserId: true,
                  brief: { select: { clientId: true, status: true } }
                }
              }
            }
          }
        }
      }
    }
  });
  const project = file?.submission.milestone.proposal;
  const access = evaluateDeliveryFileAccess(file ? {
    scanStatus: file.scanStatus,
    briefStatus: project?.brief.status,
    creatorUserId: project?.creatorUserId,
    clientId: project?.brief.clientId
  } : null, session.user.id);
  if (access === "NOT_FOUND") return NextResponse.json({ error: "Delivery file not found." }, { status: 404 });
  if (access === "FORBIDDEN") return NextResponse.json({ error: "You do not have permission to access this file." }, { status: 403 });

  try {
    const url = await createDeliveryDownloadUrl(file!.objectKey, file!.originalName);
    return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store, private" } });
  } catch {
    return NextResponse.json({ error: "The delivery file is temporarily unavailable." }, { status: 503 });
  }
}
