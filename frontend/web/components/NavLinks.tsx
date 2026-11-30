"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/practice", label: "PRACTICE", match: (path: string) => path.startsWith("/practice") },
  // Presentations live on the home page and under /projects and /recordings.
  { href: "/", label: "PRESENTATIONS", prefix: "MY", tour: "nav-presentations", match: (path: string) => path === "/" || path.startsWith("/projects") || path.startsWith("/recordings") },
  { href: "/how-it-works", label: "HOW IT WORKS", match: (path: string) => path.startsWith("/how-it-works") },
  { href: "/rubric", label: "RUBRIC", match: (path: string) => path.startsWith("/rubric") },
];

/** The site's destinations. The current one is marked for assistive technology and underlined. */
export function NavLinks() {
  return <NavLinkList path={usePathname() ?? ""} />;
}

/** The links themselves; with no path (while prerendering), none is marked current. */
export function NavLinkList({ path }: { path: string }) {
  return (
    <>
      {links.map(({ href, label, prefix, tour, match }) => {
        const current = path !== "" && match(path);
        return (
          <Link key={href} href={href} data-tour={tour} aria-current={current ? "page" : undefined}
            className={`nav-link text-cream ${current ? "underline decoration-amber" : ""}`}>
            {/* Phones show the shorter label so the four links fit on one row. */}
            <span>{prefix && <><span className="max-sm:hidden">{prefix}</span> </>}{label}</span>
          </Link>
        );
      })}
    </>
  );
}
