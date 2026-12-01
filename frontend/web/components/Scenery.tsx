import { pageColumn } from "@/components/PageHeading";

/**
 * The footer on every page: a quiet line under the content, with whether this
 * build syncs to an account or keeps sample data in the browser. Scenery stays
 * on the home page.
 */
export function SiteFooter() {
  const live = Boolean(process.env.NEXT_PUBLIC_SPEAKUP_API_URL);
  return (
    <footer className="mt-auto w-full pt-14">
      <div className="border-t-2 border-line">
        <div className={`${pageColumn} flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-5`}>
          <p className="text-sm text-muted">SpeakUp · DS3 at UC San Diego</p>
          <p className="font-mono text-xs text-muted">{live ? "LIVE SYNC" : "LOCAL DEMO"}</p>
        </div>
      </div>
    </footer>
  );
}
