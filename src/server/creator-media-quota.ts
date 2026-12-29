import "server-only";
import type { Prisma } from "@prisma/client";

export async function getCreatorMediaStorageUsage(db: Prisma.TransactionClient, creatorId: string) {
  const now = new Date();
  const [activeIntents, storedOriginals, cleanupPending, derivatives] = await Promise.all([
    db.creatorMediaAsset.aggregate({
      where: { creatorId, status: "INITIATED", uploadExpiresAt: { gt: now } },
      _sum: { expectedSizeBytes: true }
    }),
    db.creatorMediaAsset.aggregate({
      where: { creatorId, status: { notIn: ["INITIATED", "DELETED"] } },
      _sum: { expectedSizeBytes: true }
    }),
    db.creatorMediaAsset.aggregate({
      where: { creatorId, status: "DELETED", processingErrorCode: { in: ["ABORT_CLEANUP_PENDING", "MEDIA_DELETE_PENDING"] } },
      _sum: { expectedSizeBytes: true }
    }),
    db.creatorMediaDerivative.aggregate({
      where: { asset: { is: { creatorId, OR: [
        { status: { not: "DELETED" } },
        { status: "DELETED", processingErrorCode: { in: ["ABORT_CLEANUP_PENDING", "MEDIA_DELETE_PENDING"] } }
      ] } } },
      _sum: { sizeBytes: true }
    })
  ]);
  const originals = (activeIntents._sum.expectedSizeBytes ?? 0n)
    + (storedOriginals._sum.expectedSizeBytes ?? 0n)
    + (cleanupPending._sum.expectedSizeBytes ?? 0n);
  const derivativeBytes = derivatives._sum.sizeBytes ?? 0n;
  return { originalsBytes: originals, derivativeBytes, usedBytes: originals + derivativeBytes };
}
