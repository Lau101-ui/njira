export type DeliveryFileAccessDecision = "NOT_FOUND" | "FORBIDDEN" | "ALLOW";

export function evaluateDeliveryFileAccess(
  file: {
    scanStatus: string;
    briefStatus: string | undefined;
    creatorUserId: string | undefined;
    clientId: string | undefined;
  } | null,
  userId: string
): DeliveryFileAccessDecision;
