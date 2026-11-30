"use client";

import { useEffect, useRef, useState } from "react";

// The dusk jungle (supplied artwork, 1536 by 1024) served as pre-sized WebP
// files from public/scenery, so it never depends on an image service.
// Wide screens get the whole scene; phones get a portrait crop centred on the
// mountains, sunset, waterfall and lake (x 500 to 1268 of the original), with
// the dark clearing at the bottom where panels sit.
const WIDE = [640, 1024, 1536];
const PORTRAIT = [480, 768];

function srcSet(name: string, widths: number[]) {
  return widths.map((width) => `/scenery/${name}-${width}.webp ${width}w`).join(", ");
}

/**
 * The scene as a full-bleed backdrop. It is decoration: hidden from assistive
 * technology, with a navy-to-dusk gradient underneath, so text placed over it
 * stays legible if the image is slow or fails to load (a failed image is hidden). `position` sets the
 * wide crop's focal point (CSS object-position).
 */
export function DuskScene({
  className,
  position = "50% 40%",
  eager = false,
}: {
  className?: string;
  position?: string;
  /** Load at once: use for the first screen of the home page. */
  eager?: boolean;
}) {
  // A failed image would otherwise show the browser's broken-image box over the hero.
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // An error before hydration fires no React event; a finished image with no size failed.
  useEffect(() => {
    const element = image.current;
    if (element?.complete && element.naturalWidth === 0) queueMicrotask(() => setFailed(true));
  }, []);
  return (
    <div aria-hidden="true" className={`dusk-scene pointer-events-none absolute inset-0 overflow-hidden ${className ?? ""}`}>
      <picture>
        <source media="(max-width: 47.99rem)" srcSet={srcSet("dusk-jungle-portrait", PORTRAIT)} sizes="100vw" type="image/webp" />
        {/* Pre-sized static files with art direction; next/image would re-encode them. */}
        <img
          src="/scenery/dusk-jungle-1024.webp"
          srcSet={srcSet("dusk-jungle", WIDE)}
          sizes="100vw"
          alt=""
          width={1536}
          height={1024}
          decoding="async"
          loading={eager ? "eager" : "lazy"}
          fetchPriority={eager ? "high" : "auto"}
          ref={image}
          onError={() => setFailed(true)}
          className={`size-full object-cover ${failed ? "invisible" : ""}`}
          style={{ objectPosition: position }}
        />
      </picture>
    </div>
  );
}
