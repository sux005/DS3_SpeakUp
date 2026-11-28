import Link from "next/link";
import { AccountButton } from "@/components/AccountButton";
import { pageColumn } from "@/components/PageHeading";
import { ThemeToggle } from "@/components/ThemeToggle";

export function SiteNav() {
  // Builds without an API URL run on bundled sample data; say so on every page of a public link.
  const sampleDataBuild = !process.env.NEXT_PUBLIC_SPEAKUP_API_URL;
  return (
    <>
      {sampleDataBuild && (
        <p role="note" className="text-balance bg-night px-4 py-1.5 text-center font-mono text-xs text-mint">
          SAMPLE-DATA DEMO · Recordings stay in your browser. Sign-in and AWS analysis are off.
        </p>
      )}
      <header className="sticky top-0 z-50 border-b-2 border-line bg-background">
        <div className={`${pageColumn} grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-3 md:py-4 sm:flex sm:flex-wrap sm:justify-between`}>
          <Link href="/" className="font-display text-[28px] font-bold leading-none tracking-tight text-ink">
            SpeakUp
          </Link>
          <nav className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-6 text-sm font-semibold tracking-wide sm:order-2 sm:basis-auto sm:gap-7">
            <Link href="/" className="nav-link text-ink">MY PRESENTATIONS</Link>
            <Link href="/practice" className="nav-link text-ink">PRACTICE</Link>
            <Link href="/rubric" className="nav-link text-ink">RUBRIC</Link>
          </nav>
          <div className="flex items-center gap-4 justify-self-end sm:order-3"><AccountButton /><ThemeToggle /></div>
        </div>
      </header>
    </>
  );
}
