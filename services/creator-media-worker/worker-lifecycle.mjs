/**
 * Atomic claim for an uploaded creator-media asset. The database predicate,
 * not a prior read, arbitrates between competing workers.
 */
export async function claimUploadedAsset(db, { assetId, leaseToken, leaseExpiresAt }) {
  if (typeof assetId !== "string" || !assetId) throw new TypeError("A non-empty asset id is required");
  if (typeof leaseToken !== "string" || !leaseToken) throw new TypeError("A non-empty lease token is required");
  if (!(leaseExpiresAt instanceof Date) || Number.isNaN(leaseExpiresAt.getTime())) {
    throw new TypeError("A valid lease expiry is required");
  }
  const result = await db.creatorMediaAsset.updateMany({
    where: { id: assetId, status: "UPLOADED" },
    data: {
      status: "QUARANTINED",
      workerLeaseToken: leaseToken,
      workerLeaseExpiresAt: leaseExpiresAt
    }
  });
  return result.count === 1;
}
