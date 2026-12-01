import Link from "next/link";
import { Suspense } from "react";
import { AccountButton } from "@/components/AccountButton";
import { NavLinkList, NavLinks } from "@/components/NavLinks";
import { pageColumn } from "@/components/PageHeading";
import { ThemeToggle } from "@/components/ThemeToggle";

// The header is navy in both themes, like the frame around the dusk scenery,
// so the wordmark and controls read the same on every page.
export function SiteNav() {
  // Builds without an API URL run on bundled sample data; say so on every page of a public link.
  const sampleDataBuild = !process.env.NEXT_PUBLIC_SPEAKUP_API_URL;
  return (
    <>
      {sampleDataBuild && (
        <p role="note" className="text-balance bg-night-soft px-4 py-1.5 text-center font-mono text-xs text-mint">
          SAMPLE-DATA DEMO · Recordings stay in your browser. Sign-in and AWS analysis are off.
        </p>
      )}
      <header data-surface="dark" className="sticky top-0 z-50 border-b-2 border-outline bg-night">
        <div className={`${pageColumn} grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 py-2.5 sm:flex sm:flex-wrap sm:justify-between md:py-3`}>
          <Link href="/" className="flex min-h-11 items-center gap-2.5 font-pixel text-[26px] leading-none font-bold tracking-wide text-cream uppercase">
            <span aria-hidden="true" className="size-4 border-2 border-outline bg-amber" />
            SpeakUp
          </Link>
          <nav aria-label="Main" className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-3.5 text-[13px] font-semibold max-[380px]:gap-x-2.5 max-[380px]:text-[12.5px] max-[340px]:gap-x-2 max-[340px]:text-[12px] sm:order-2 sm:basis-auto sm:gap-7 sm:text-sm sm:tracking-wide">
            {/* The current page is only known in the browser; the prerendered links mark none. */}
            <Suspense fallback={<NavLinkList path="" />}><NavLinks /></Suspense>
          </nav>
          <div className="flex items-center gap-4 justify-self-end sm:order-3"><AccountButton /><ThemeToggle /></div>
        </div>
      </header>
    </>
  );
}
