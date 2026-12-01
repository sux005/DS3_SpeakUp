// The pixel-art SpeakUp dinosaur (public/mascot/pixel-guide-neutral*): the
// welcoming, neutral guide pose, supplied by the project owner. It is shown at
// its own proportions (949 by 1084 after trimming its transparent margin) from
// pre-sized WebP files, and never stretched. Only this neutral pose exists; the
// recording and results poses still use the original artwork in Mascot.tsx.
const WIDTHS = [160, 320, 480];

export function PixelGuide({
  className,
  flip = false,
  alt = "",
  sizes = "160px",
}: {
  /** Set the width here, for example "w-24". The height follows the artwork. */
  className?: string;
  /** Face left. The artwork faces right. */
  flip?: boolean;
  /** Leave empty when nearby text already says what is happening. */
  alt?: string;
  sizes?: string;
}) {
  return (
    // Pre-sized static files; next/image would re-encode them.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      data-mascot="pixel-neutral"
      src="/mascot/pixel-guide-neutral-320.webp"
      srcSet={WIDTHS.map((width) => `/mascot/pixel-guide-neutral-${width}.webp ${width}w`).join(", ")}
      sizes={sizes}
      alt={alt}
      width={949}
      height={1084}
      decoding="async"
      className={`block h-auto ${className ?? ""}`}
      style={flip ? { transform: "scaleX(-1)" } : undefined}
    />
  );
}
