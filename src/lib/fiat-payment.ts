import type { IssuanceOrderFiatPayment } from "@/lib/api/types";

/** True once the euro payment can no longer move without an administrator. */
export function isFiatPaymentFinished(
  payment: IssuanceOrderFiatPayment | null | undefined,
): boolean {
  if (!payment) return false;
  if (payment.status === "FAILED") return true;
  return payment.steps.some(
    (s) =>
      s.status === "FAILED" || (s.name === "SETTLEMENT" && s.status === "DONE"),
  );
}
