"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { buttonClass } from "@/components/Button";
import { NeedsConfirmationError, PASSWORD_RULES, friendlyAuthError, useAuth } from "@/lib/auth";

type Mode = "signin" | "signup" | "confirm";

const field = "rounded-xl border-2 border-outline bg-cream px-3 py-2.5 text-base font-normal text-night";
const fieldLabel = "flex flex-col gap-1.5 text-sm font-semibold text-mint";
const textButton = "cursor-pointer font-semibold text-mint underline underline-offset-4 disabled:opacity-60";

// The sign-in popup: sign in, create an account, or enter the emailed code.
// Opened from the account button in the nav, or by any action that needs an account.
export function SignInDialog({ inline = false }: { inline?: boolean }) {
  const titleId = useId();
  const { signIn, signUp, confirmSignUp, resendCode, closeSignIn, googleEnabled, startGoogleSignIn, signInHasPendingAction } = useAuth();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // True when sign-up hit an email that already has an account. The code step then answers
  // exactly as it would for a new account, so it can't be used to check who has signed up.
  const [existing, setExisting] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  // Focus the first field, keep Tab inside the popup, close on Escape, and give focus
  // back to whatever opened the popup.
  useEffect(() => {
    if (inline) return;
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLInputElement>("input")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSignIn();
      if (event.key !== "Tab" || !panel.current) return;
      const focusable = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const inside = panel.current.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [closeSignIn, inline]);

  function switchMode(target: Mode) {
    setMode(target);
    setError(null);
    setNotice(null);
    setExisting(false);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      if (caught instanceof NeedsConfirmationError) {
        setMode("confirm");
        setNotice("Your account isn’t confirmed yet. Enter the code we emailed you.");
      } else {
        setError(friendlyAuthError(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === "signin") {
      void run(() => signIn(email, password));
    } else if (mode === "signup") {
      void run(async () => {
        try {
          await signUp(email, password);
        } catch (caught) {
          // Say the same thing whether or not the email already has an account, so the
          // popup can't be used to find out who has signed up.
          if ((caught as { code?: string; name?: string } | null)?.code !== "UsernameExistsException"
            && (caught as { name?: string } | null)?.name !== "UsernameExistsException") throw caught;
          setExisting(true);
        }
        setMode("confirm");
        setNotice(`If ${email.trim()} can be used, we sent it a code. Enter it below to finish. Already have an account? Go back and sign in.`);
      });
    } else {
      void run(async () => {
        if (existing) throw { code: "CodeMismatchException" };
        await confirmSignUp(email, code);
        // The password is still in the form, so sign in right away instead of asking again.
        await signIn(email, password);
      });
    }
  }

  const heading = mode === "signin" ? "Sign in" : mode === "signup" ? "Create an account" : "Confirm your email";
  const submitLabel = mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Confirm";

  return (
    <div className={inline ? "mx-auto w-full max-w-md" : "fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-night/60 p-4"} onMouseDown={(event) => {
      if (!inline && event.target === event.currentTarget) closeSignIn();
    }}>
      <div ref={panel} role={inline ? undefined : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby={titleId} data-surface="dark"
        className="frame-panel relative flex w-full max-w-md flex-col gap-5 rounded-xl p-7 md:p-8">
        {!inline && (
          <button type="button" aria-label="Close" onClick={closeSignIn}
            className="absolute top-3 right-3 flex size-11 cursor-pointer items-center justify-center rounded-xl text-2xl leading-none text-cream/80 hover:text-cream">
            ×
          </button>
        )}
        <div className="flex flex-col gap-2 pr-6">
          {inline
            ? <h1 id={titleId} className="font-pixel text-3xl font-bold text-cream">{heading}</h1>
            : <h2 id={titleId} className="font-pixel text-3xl font-bold text-cream">{heading}</h2>}
          <p className="text-[16px] text-cream/85">
            {mode === "confirm" ? "Check your inbox for a 6-digit code." : "An account keeps your recordings and scores so you can track your progress."}
          </p>
        </div>

        {googleEnabled && mode !== "confirm" && (
          <div className="flex flex-col gap-4">
            <button type="button" disabled={busy} className={`${buttonClass("secondary")} disabled:opacity-60`}
              onClick={() => void run(() => startGoogleSignIn(`${window.location.pathname}${window.location.search}`))}>
              Continue with Google
            </button>
            {signInHasPendingAction && (
              <p className="text-sm text-amber">Google sign-in leaves this page, so anything not saved yet, like a recording, is lost. Use your email to keep it.</p>
            )}
            <p className="flex items-center gap-3 text-sm text-cream/70" aria-hidden="true">
              <span className="h-px flex-1 bg-night-line" />or use your email<span className="h-px flex-1 bg-night-line" />
            </p>
          </div>
        )}

        <form onSubmit={submit} className="flex flex-col gap-4">
          <label className={fieldLabel}>
            Email
            <input type="email" required autoComplete="email" value={email} readOnly={mode === "confirm"}
              onChange={(event) => setEmail(event.target.value)} className={field} />
          </label>
          {mode !== "confirm" && (
            <label className={fieldLabel}>
              Password
              <input type="password" required autoComplete={mode === "signup" ? "new-password" : "current-password"}
                minLength={mode === "signup" ? 12 : undefined} value={password}
                onChange={(event) => setPassword(event.target.value)} className={field} />
              {mode === "signup" && <span className="font-normal text-cream/75">{PASSWORD_RULES}</span>}
            </label>
          )}
          {mode === "confirm" && (
            <label className={fieldLabel}>
              Confirmation code
              <input inputMode="numeric" required autoComplete="one-time-code" value={code}
                onChange={(event) => setCode(event.target.value)} className={field} />
            </label>
          )}
          {notice && <p className="text-[15px] text-mint" role="status">{notice}</p>}
          {error && <p className="text-[15px] font-semibold text-amber" role="alert">{error}</p>}
          {mode === "signup" && (
            <p className="text-sm text-cream/85">
              By creating an account you agree to the{" "}
              <a href="/terms" target="_blank" rel="noopener" className="font-semibold text-mint underline underline-offset-2">Terms</a> and confirm you have read the{" "}
              <a href="/privacy" target="_blank" rel="noopener" className="font-semibold text-mint underline underline-offset-2">Privacy notice</a>.
              Recordings you submit are processed on AWS.
            </p>
          )}
          <button type="submit" disabled={busy} className={`${buttonClass("primary")} mt-1 disabled:opacity-60`}>
            {busy ? "Please wait…" : submitLabel}
          </button>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-[15px]">
            {mode === "signin" && (
              <button type="button" className={textButton} onClick={() => switchMode("signup")}>New here? Create an account</button>
            )}
            {mode === "signup" && (
              <button type="button" className={textButton} onClick={() => switchMode("signin")}>Have an account? Sign in</button>
            )}
            {mode === "confirm" && (
              <button type="button" disabled={busy} className={textButton}
                onClick={() => void run(async () => {
                  if (!existing) await resendCode(email);
                  setNotice("We sent a new code.");
                })}>
                Send a new code
              </button>
            )}
            {mode === "confirm" && (
              // An account that was never confirmed gets its real code step through sign-in.
              <button type="button" className={textButton} onClick={() => switchMode("signin")}>Back to sign in</button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
