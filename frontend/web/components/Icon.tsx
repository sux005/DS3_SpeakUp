// Small inline icons for button labels. Drawn as SVG rather than text symbols,
// which some phones render as colour emoji. Always decorative: the button's
// words carry the meaning.
const paths = {
  record: <circle cx="12" cy="12" r="6" fill="currentColor" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="1" fill="currentColor" />,
  pause: <path d="M8 6v12M16 6v12" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />,
  play: <path d="M8 5.5v13l10.5-6.5Z" fill="currentColor" strokeLinejoin="round" />,
  upload: <path d="M12 18V6M6.5 11.5 12 6l5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />,
};

export function Icon({ name, className = "size-4" }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className={`shrink-0 ${className}`}>
      {paths[name]}
    </svg>
  );
}
