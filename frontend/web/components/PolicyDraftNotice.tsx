import { policyIsDraft, sitePolicy } from "@/lib/site-policy";

/** Visible while the operator, contact, minimum age or effective date is not yet decided. */
export function PolicyDraftNotice() {
  if (!policyIsDraft()) return null;
  return (
    <div role="note" className="w-full rounded-xl border-2 border-rust bg-pale p-4 text-ink">
      <p className="font-semibold">Draft: not yet final</p>
      <p className="mt-1 text-sm">
        The people who run SpeakUp still need to add {[
          !sitePolicy.operatorName && "who operates the service",
          !sitePolicy.contactEmail && "a contact address",
          sitePolicy.minimumAge === null && "a minimum age",
          !sitePolicy.effectiveDate && "an effective date",
        ].filter(Boolean).join(", ")}. The description of how SpeakUp handles data below reflects how the app works today.
      </p>
    </div>
  );
}

/** The contact line used by both policy pages. */
export function PolicyContact() {
  return sitePolicy.contactEmail
    ? <a className="font-semibold text-teal underline" href={`mailto:${sitePolicy.contactEmail}`}>{sitePolicy.contactEmail}</a>
    : <span className="font-semibold">the contact address that will be listed here before launch</span>;
}
