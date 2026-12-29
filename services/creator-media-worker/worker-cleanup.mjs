const PENDING_CLEANUP_CODES = new Set(["MEDIA_DELETE_PENDING", "ABORT_CLEANUP_PENDING", "REJECTED_CLEANUP_PENDING"]);

export async function cleanupDeletedCreatorMediaAsset({ db, asset, abortMultipart, deleteObject }) {
  if (!db?.$transaction || !asset?.id || !["DELETED", "REJECTED"].includes(asset.status)) throw new Error("INVALID_DELETED_MEDIA_ASSET");
  if (!PENDING_CLEANUP_CODES.has(asset.processingErrorCode)) throw new Error("MEDIA_CLEANUP_NOT_PENDING");
  if (typeof deleteObject !== "function") throw new Error("DELETE_OBJECT_REQUIRED");

  if (asset.storageUploadId) {
    if (typeof abortMultipart !== "function") throw new Error("ABORT_MULTIPART_REQUIRED");
    await abortMultipart({ objectKey: asset.originalObjectKey, uploadId: asset.storageUploadId });
  }
  await deleteObject(asset.originalObjectKey);
  for (const derivative of asset.derivatives ?? []) await deleteObject(derivative.objectKey);

  // Claim the final DB transition before removing derivative rows. If another
  // worker completed this cleanup first, its marker has already been cleared;
  // this worker must not perform a second, unguarded DB cleanup.
  const finalised = await db.$transaction(async (tx) => {
    const updated = await tx.creatorMediaAsset.updateMany({
      where: { id: asset.id, status: asset.status, processingErrorCode: asset.processingErrorCode },
      data: { storageUploadId: null, processingErrorCode: null }
    });
    if (updated.count !== 1) return false;
    await tx.creatorMediaDerivative.deleteMany({ where: { assetId: asset.id } });
    return true;
  });
  return {
    deletedObjectCount: 1 + (asset.derivatives?.length ?? 0),
    databaseFinalised: finalised
  };
}
