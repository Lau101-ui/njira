import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";
import { deliveryStorageEnabled, getDeliveryStorage } from "@/server/delivery-storage";
import { inspectDeliveryFile, scanDeliveryFile, type CheckedDeliveryFile } from "@/server/delivery-file-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILES = 5;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  const expectedOrigin = new URL(process.env.BETTER_AUTH_URL ?? request.url).origin;
  if (!origin || origin !== expectedOrigin) return NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 });
  if (!deliveryStorageEnabled()) return NextResponse.json({ error: "Secure project delivery is not enabled yet." }, { status: 503 });

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user?.id) return NextResponse.json({ error: "Sign in to submit project files." }, { status: 401 });
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true } });
  if (!user || user.status !== "ACTIVE") return NextResponse.json({ error: "An active account is required." }, { status: 403 });

  const { id } = await params;
  const milestone = await prisma.milestone.findUnique({
    where: { id },
    select: {
      id: true, status: true,
      proposal: { select: { status: true, creatorUserId: true, brief: { select: { status: true } } } }
    }
  });
  if (!milestone?.proposal || milestone.proposal.status !== "ACCEPTED" || milestone.proposal.brief.status !== "AWARDED") {
    return NextResponse.json({ error: "An active accepted project was not found." }, { status: 404 });
  }
  if (milestone.proposal.creatorUserId !== session.user.id) return NextResponse.json({ error: "Only the assigned creator can submit delivery files." }, { status: 403 });
  if (milestone.status !== "IN_PROGRESS") return NextResponse.json({ error: "Start this milestone before submitting its delivery." }, { status: 409 });
  const recentSubmissions = await prisma.milestoneSubmission.count({ where: { submittedByUserId: session.user.id, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });
  if (recentSubmissions >= 10) return NextResponse.json({ error: "You have reached the delivery submission limit. Try again later." }, { status: 429 });

  let form: FormData;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: "Invalid upload form." }, { status: 400 }); }
  const note = typeof form.get("note") === "string" ? String(form.get("note")).trim() : "";
  const files = form.getAll("files").filter((value): value is File => value instanceof File && value.size > 0);
  if (note.length < 10 || note.length > 2000) return NextResponse.json({ error: "Add a delivery note between 10 and 2,000 characters." }, { status: 400 });
  if (!files.length || files.length > MAX_FILES) return NextResponse.json({ error: "Attach between 1 and 5 files." }, { status: 400 });
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) return NextResponse.json({ error: "The combined upload limit is 4 MB." }, { status: 413 });

  const checked: CheckedDeliveryFile[] = [];
  try {
    for (const file of files) {
      const inspected = await inspectDeliveryFile(file);
      await scanDeliveryFile(inspected);
      checked.push(inspected);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "A file failed security checks.";
    return NextResponse.json({ error: message }, { status: 422 });
  }

  const { client, bucket } = getDeliveryStorage();
  const submissionId = randomUUID();
  const uploadedKeys: string[] = [];
  try {
    for (const file of checked) {
      const key = `deliveries/${milestone.id}/${submissionId}/${randomUUID()}.${file.extension}`;
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: file.bytes, ContentLength: file.bytes.length,
        ContentType: file.contentType, Metadata: { sha256: file.sha256, scanstatus: "clean" }
      }));
      uploadedKeys.push(key);
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${session.user.id})::bigint)`;
      const recent = await tx.milestoneSubmission.count({ where: { submittedByUserId: session.user.id, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });
      if (recent >= 10) throw new Error("RATE_LIMITED");
      const current = await tx.milestone.findUnique({ where: { id }, select: { status: true } });
      if (current?.status !== "IN_PROGRESS") throw new Error("MILESTONE_STATE_CHANGED");
      const latest = await tx.milestoneSubmission.aggregate({ where: { milestoneId: id }, _max: { revision: true } });
      const revision = (latest._max.revision ?? 0) + 1;
      const changed = await tx.milestone.updateMany({ where: { id, status: "IN_PROGRESS" }, data: { status: "SUBMITTED" } });
      if (changed.count !== 1) throw new Error("MILESTONE_STATE_CHANGED");
      const submission = await tx.milestoneSubmission.create({
        data: {
          id: submissionId, milestoneId: id, submittedByUserId: session.user.id, revision, note,
          files: { create: checked.map((file, index) => ({
            objectKey: uploadedKeys[index], originalName: file.originalName,
            contentType: file.contentType, sizeBytes: file.bytes.length,
            sha256: file.sha256, scanStatus: "CLEAN"
          })) }
        },
        select: { id: true, revision: true, createdAt: true }
      });
      return submission;
    });
    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    await Promise.all(uploadedKeys.map((key) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => undefined)));
    if (error instanceof Error && error.message === "MILESTONE_STATE_CHANGED") return NextResponse.json({ error: "This milestone changed. Refresh and try again." }, { status: 409 });
    if (error instanceof Error && error.message === "RATE_LIMITED") return NextResponse.json({ error: "You have reached the delivery submission limit. Try again later." }, { status: 429 });
    console.error("NJIRA delivery submission failed.");
    return NextResponse.json({ error: "The delivery could not be saved. Please try again." }, { status: 500 });
  }
}
