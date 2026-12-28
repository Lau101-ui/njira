/**
 * Evaluate access after the delivery file and its project relations are loaded.
 * Authentication and active-account checks remain the route's responsibility.
 */
export function evaluateDeliveryFileAccess(file, userId) {
  if (!file || file.scanStatus !== "CLEAN" || file.briefStatus !== "AWARDED") {
    return "NOT_FOUND";
  }
  if (file.creatorUserId !== userId && file.clientId !== userId) {
    return "FORBIDDEN";
  }
  return "ALLOW";
}
