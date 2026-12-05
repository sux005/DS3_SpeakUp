import Link from "next/link";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { PolicyContact, PolicyDraftNotice } from "@/components/PolicyDraftNotice";
import {
  ABANDONED_UPLOAD_DAYS,
  DELETED_RECOVERY_DAYS,
  LOG_RETENTION_DAYS,
  STORAGE_VERSION_EXPIRY_DAYS,
  sitePolicy,
} from "@/lib/site-policy";

export const metadata = { title: "Privacy notice · SpeakUp" };

// Every statement here describes how the code and the AWS stack behave today.
// Change this page in the same pull request as any change to what SpeakUp
// collects, where it goes, or how long it is kept.

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex w-full max-w-3xl flex-col gap-3">
      <h2 className="font-display text-2xl font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <PageShell>
      <PageHeading title="Privacy notice" subtitle={sitePolicy.effectiveDate ? `Effective ${sitePolicy.effectiveDate}` : "How SpeakUp handles your recordings and account"} crumb="SPEAKUP" crumbHref="/" />
      <PolicyDraftNotice />

      <Section title="In short">
        <ul className="list-disc space-y-2 pl-6">
          <li>SpeakUp is a student project{sitePolicy.operatorName ? ` run by ${sitePolicy.operatorName}` : ""} that gives feedback on practice presentations.</li>
          <li>When you choose <strong>Score Audio</strong>, your recording is uploaded to SpeakUp’s private cloud storage on Amazon Web Services (AWS) in the United States, transcribed, measured, and used to generate coaching.</li>
          <li>Your recordings are visible only to your account. SpeakUp does not sell your data, show ads, or use analytics or advertising cookies.</li>
          <li>You can move recordings and presentations to Trash and restore them for {DELETED_RECOVERY_DAYS} days; after that they are permanently removed.</li>
        </ul>
      </Section>

      <Section title="What we collect">
        <ul className="list-disc space-y-2 pl-6">
          <li><strong>Account details:</strong> your email address and a password you choose, handled by Amazon Cognito. SpeakUp never sees or stores your password. Accounts may use an authenticator app for two-step sign-in. Where Google sign-in is offered and you use it, Google shares your name and email address with SpeakUp through Cognito.</li>
          <li><strong>Recordings you submit:</strong> the audio file, its size, type and a checksum used to detect duplicate uploads.</li>
          <li><strong>Results made from them:</strong> a transcript with word timings, measurements such as pace, filler words and pauses, and written coaching.</li>
          <li><strong>What you type:</strong> presentation titles and descriptions.</li>
          <li><strong>Service records:</strong> request logs (time, route, status, and request and recording identifiers) and daily usage counts used to keep the service within its limits. Logs never contain your audio, transcript text or sign-in tokens.</li>
        </ul>
      </Section>

      <Section title="Who processes it">
        <ul className="list-disc space-y-2 pl-6">
          <li><strong>Amazon Web Services</strong> stores your account, recordings and results (Amazon Cognito, S3 and DynamoDB in the us-east-2 Region), transcribes recordings (Amazon Transcribe), and generates coaching with a language model (Amazon Bedrock). AWS processes this data under its own service terms.</li>
          <li><strong>Vercel</strong> hosts the website and may keep standard web request logs, such as IP addresses, under its own terms.</li>
          <li><strong>Your browser’s speech recognition:</strong> while you record, the live transcript preview may use your browser’s built-in speech recognition. Some browsers, including Chrome, send that audio to their provider (for example Google) to turn it into text. Where SpeakUp turns on live AWS transcription instead, the preview audio goes to Amazon Transcribe. This preview is not saved by SpeakUp.</li>
        </ul>
        <p className="text-sm text-muted">SpeakUp does not use your recordings to train its own models. Whether a provider may use content to improve its services depends on that provider’s terms and the account’s settings.</p>
      </Section>

      <Section title="How long we keep it">
        <ul className="list-disc space-y-2 pl-6">
          <li>Recordings and results stay in your account until you delete them.</li>
          <li>Deleted recordings and presentations stay in Trash for {DELETED_RECOVERY_DAYS} days so you can restore them, then they are removed automatically (usually within a few days of the deadline). You can also delete a recording permanently from Trash right away.</li>
          <li>Storage keeps replaced or removed file versions for up to {STORAGE_VERSION_EXPIRY_DAYS} more days before they expire, so complete removal can take up to about {DELETED_RECOVERY_DAYS + STORAGE_VERSION_EXPIRY_DAYS} days after you move something to Trash.</li>
          <li>Uploads that were started but never finished, and recordings that failed to process, are removed after {ABANDONED_UPLOAD_DAYS} days.</li>
          <li>In the production environment, database backups can hold deleted records for up to 35 days.</li>
          <li>Service logs are kept for {LOG_RETENTION_DAYS} days. Daily usage counts expire a few days after the day they count.</li>
          <li>Your account stays until you ask us to delete it.</li>
        </ul>
      </Section>

      <Section title="Stored in your browser">
        <p>SpeakUp keeps a few things in your browser’s storage so the app works: your sign-in session, light or dark mode, whether you have seen the walkthrough, and a recording preference. The sample-data demo keeps its example presentations in your browser only. None of this is used for tracking, so SpeakUp does not show a cookie banner.</p>
      </Section>

      <Section title="Your choices and requests">
        <ul className="list-disc space-y-2 pl-6">
          <li>Delete any recording or presentation from the app; it goes to Trash first.</li>
          <li>To delete your account and everything in it, get a copy of your data, or correct something, contact <PolicyContact />. We will confirm the request comes from the account’s email address before acting.</li>
        </ul>
      </Section>

      <Section title="Security">
        <p>Recordings are stored privately and encrypted at rest, sent over encrypted connections, and played back through links that expire within 15 minutes. Each request is checked against your signed-in account, so one account cannot open another account’s recordings. No online service can promise perfect security; please use a strong, unique password.</p>
      </Section>

      <Section title="Children">
        <p>{sitePolicy.minimumAge ? `SpeakUp is not intended for anyone under ${sitePolicy.minimumAge}.` : "The minimum age for SpeakUp accounts has not been set yet."} If you believe a child has created an account, contact <PolicyContact /> and we will delete it.</p>
      </Section>

      <Section title="Changes">
        <p>If this notice changes, the new version will appear on this page with its effective date. See also the <Link href="/terms" className="font-semibold text-teal underline">Terms and acceptable use</Link>.</p>
      </Section>
    </PageShell>
  );
}
