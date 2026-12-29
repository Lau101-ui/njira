const REQUIRED_VARIANTS = Object.freeze({
  IMAGE: Object.freeze(["thumb", "card", "detail"]),
  VIDEO: Object.freeze(["playback", "poster"]),
  PDF: Object.freeze(["preview"])
});

export function expectedDerivativeVariants(type) {
  const variants = REQUIRED_VARIANTS[type];
  if (!variants) throw new Error("MEDIA_TYPE_UNSUPPORTED");
  return [...variants];
}

/**
 * Persist all derivative metadata and mark READY inside the caller's database
 * transaction. The final state change is fenced by the active worker lease.
 */
export async function persistReadyDerivatives(tx, input) {
  const expected = [...input.expectedVariants].sort();
  const actual = input.records.map((record) => record.variant).sort();
  if (
    expected.length === 0 ||
    new Set(expected).size !== expected.length ||
    actual.length !== expected.length ||
    new Set(actual).size !== actual.length ||
    expected.some((variant, index) => variant !== actual[index])
  ) {
    throw new Error("DERIVATIVE_SET_INCOMPLETE");
  }

  for (const record of input.records) {
    if (record.assetId !== input.assetId || !record.objectKey || !record.contentType || record.sizeBytes <= 0n) {
      throw new Error("DERIVATIVE_RECORD_INVALID");
    }
    await tx.creatorMediaDerivative.upsert({
      where: { assetId_variant: { assetId: record.assetId, variant: record.variant } },
      create: record,
      update: record
    });
  }

  const ready = await tx.creatorMediaAsset.updateMany({
    where: input.leaseWhere,
    data: {
      status: "READY",
      visibility: "PRIVATE",
      processedAt: input.processedAt ?? new Date(),
      processingErrorCode: null,
      workerLeaseToken: null,
      workerLeaseExpiresAt: null
    }
  });
  if (ready.count !== 1) throw new Error("ASSET_STATE_CHANGED");
}

export async function cleanupUploadedObjects(keys, deleteObject) {
  const uniqueKeys = [...new Set(keys)];
  const results = await Promise.allSettled(uniqueKeys.map((key) => deleteObject(key)));
  return results.flatMap((result, index) => result.status === "rejected" ? [uniqueKeys[index]] : []);
}
