import limits from "@/data/account-limits.json";

// Owner and contact details for the Privacy Notice and Terms.
//
// These are decisions for the people who run SpeakUp, not values to guess.
// While any required field is empty the policy pages show a visible
// "draft" notice, and the launch checklist treats them as unresolved.
// Values here are public: never put a secret in this file.

export const sitePolicy = {
  /** Who operates SpeakUp, as it should appear to users (a team or person). */
  operatorName: "DS3 SpeakUp Team",
  /** A monitored address for privacy, deletion and abuse requests. */
  contactEmail: "info@ds3.club",
  /** Minimum age to create an account (an owner decision; see the launch notes). */
  minimumAge: 18 as number | null,
  /** ISO date the current text took effect, once published. */
  effectiveDate: "2026-12-02",
};

// Retention facts, kept in step with the backend: the recovery and abandoned
// windows come from the same limits file the app uses (PAYLOAD_RECOVERY_DAYS,
// ABANDONED_RETENTION_DAYS); storage-version expiry and log retention mirror
// infra/speakup.yaml (NoncurrentVersionExpiration, LogRetentionDays default).
export const DELETED_RECOVERY_DAYS = limits.deleted_recovery_days;
export const ABANDONED_UPLOAD_DAYS = limits.abandoned_retention_days;
export const STORAGE_VERSION_EXPIRY_DAYS = 30;
export const LOG_RETENTION_DAYS = 14;

export function policyIsDraft(policy = sitePolicy): boolean {
  return !policy.operatorName || !policy.contactEmail || policy.minimumAge === null || !policy.effectiveDate;
}
