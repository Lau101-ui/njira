const PENDING_CLEANUP_CODES = new Set(["MEDIA_DELETE_PENDING", "ABORT_CLEANUP_PENDING"]);

export async function cleanupDeletedCreatorMediaAsset({ db, asset, abortMultipart, deleteObject }) {
  if (!db?.$transaction || !asset?.id || asset.status !== "DELETED") throw new Error("INVALID_DELETED_MEDIA_ASSET");
  if (!PENDING_CLEANUP_CODES.has(asset.processingErrorCode)) throw new Error("MEDIA_CLEANUP_NOT_PENDING");
  if (typeof deleteObject !== "function") throw new Error("DELETE_OBJECT_REQUIRED");

  if (asset.storageUploadId) {
    if (typeof abortMultipart !== "function") throw new Error("ABORT_MULTIPART_REQUIRED");
    await abortMultipart({ objectKey: asset.originalObjectKey, uploadId: asset.storageUploadId });
  }
  await deleteObject(asset.originalObjectKey);
  for (const derivative of asset.derivatives ?? []) await deleteObject(derivative.objectKey);

  await db.$transaction(async (tx) => {
    await tx.creatorMediaDerivative.deleteMany({ where: { assetId: asset.id } });
    await tx.creatorMediaAsset.updateMany({
      where: { id: asset.id, status: "DELETED", processingErrorCode: asset.processingErrorCode },
      data: { storageUploadId: null, processingErrorCode: null }
    });
  });
  return { deletedObjectCount: 1 + (asset.derivatives?.length ?? 0) };
}
