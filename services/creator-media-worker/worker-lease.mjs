/**
 * Prisma predicate shared by every worker transition. The lease token fences
 * stale workers; the expiry predicate prevents an expired owner from advancing.
 */
export function buildLeaseFenceWhere({ id, status, token, now = new Date() }) {
  if (typeof id !== "string" || !id) throw new TypeError("A non-empty asset id is required");
  if (typeof token !== "string" || !token) throw new TypeError("A non-empty lease token is required");
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("A valid lease-check time is required");
  if (Array.isArray(status)) {
    if (status.length === 0 || status.some((value) => typeof value !== "string" || !value)) {
      throw new TypeError("At least one valid status is required");
    }
    return { id, status: { in: status }, workerLeaseToken: token, workerLeaseExpiresAt: { gt: now } };
  }
  if (typeof status !== "string" || !status) throw new TypeError("A valid status is required");
  return { id, status, workerLeaseToken: token, workerLeaseExpiresAt: { gt: now } };
}
