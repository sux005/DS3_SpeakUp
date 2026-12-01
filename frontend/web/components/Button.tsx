import Link from "next/link";
import type { ComponentProps } from "react";

type Variant = "primary" | "secondary" | "accent" | "quiet" | "review";

const variants: Record<Variant, string> = {
  // Orange marks the one main action on a screen.
  primary: "bg-amber text-night",
  secondary: "bg-card text-ink",
  accent: "bg-amber text-night",
  review: "bg-teal text-cream dark:bg-mint dark:text-night px-3!",
  // An outlined button for a choice that should not look inviting, such as discarding a take.
  quiet: "bg-transparent text-ink on-dark:border-cream/70 on-dark:text-cream",
};

// Rounded, outlined buttons with a flat shadow the press pushes into.
const base =
  "btn inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-outline px-5 text-[15px] font-semibold";

export function buttonClass(variant: Variant = "primary") {
  return `${base} ${variants[variant]}`;
}

export function ButtonLink({
  variant,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant }) {
  return <Link className={buttonClass(variant)} {...props} />;
}

export function Button({
  variant,
  ...props
}: ComponentProps<"button"> & { variant?: Variant }) {
  return <button type="button" className={buttonClass(variant)} {...props} />;
}
