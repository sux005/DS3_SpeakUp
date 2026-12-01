import Link from "next/link";
import type { ReactNode } from "react";

// Every page shares this column, and the nav and footer align to it.
export const pageColumn = "mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8";

export function PageShell({ children }: { children: ReactNode }) {
  return (
    <main className={`${pageColumn} flex flex-col items-start gap-8 py-8 md:py-12`}>
      {children}
    </main>
  );
}

export function PageHeading({
  crumb,
  crumbHref,
  title,
  subtitle,
  showBackArrow = true,
  action,
}: {
  crumb?: string;
  crumbHref?: string;
  title: ReactNode;
  subtitle: string;
  showBackArrow?: boolean;
  /** Kept for callers; every title now uses the rounded display face. */
  plainTitle?: boolean;
  action?: ReactNode;
}) {
  const heading = (
    <h1 className={`font-display tracking-tight min-w-0 text-4xl leading-[1.1] font-bold break-words text-ink md:text-[44px]`}>{title}</h1>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {!crumb ? null : crumbHref ? (
        <Link href={crumbHref} className="nav-link w-fit font-mono text-xs text-teal">
          {showBackArrow && "← "}{crumb}
        </Link>
      ) : (
        <p className="font-mono text-xs text-teal">{crumb}</p>
      )}
      {action ? <div className="flex items-start justify-between gap-4">{heading}{action}</div> : heading}
      <p className="max-w-3xl text-[17px] text-muted">{subtitle}</p>
    </div>
  );
}
