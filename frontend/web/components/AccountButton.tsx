"use client";

import { SignInDialog } from "@/components/SignInDialog";
import { useAuth } from "@/lib/auth";
import { SIGN_OUT_WARNING, hasUnsavedRecording } from "@/lib/unsaved-recording";

const linkButton = "nav-link cursor-pointer text-sm font-semibold tracking-wide text-cream";

// The nav's corner account control: "SIGN IN" for guests, the email and "SIGN OUT"
// once signed in. It also hosts the sign-in popup, which other pages open with
// openSignIn(). Hidden when accounts aren't set up on this site.
export function AccountButton() {
  const { configured, ready, user, signInOpen, openSignIn, signOut } = useAuth();
  if (!configured || !ready) return null;

  // Signing out clears the account's presentations, which removes the recorder on a
  // new-attempt page and its take with it, so ask first while a take is unsaved.
  function confirmSignOut() {
    if (hasUnsavedRecording() && !window.confirm(SIGN_OUT_WARNING)) return;
    void signOut();
  }

  return (
    <>
      {user ? (
        <div className="flex items-center gap-3">
          <span className="hidden max-w-[16rem] truncate text-sm text-cream/80 md:inline" title={user.email}>{user.email}</span>
          <button type="button" className={linkButton} onClick={confirmSignOut}>SIGN OUT</button>
        </div>
      ) : (
        <button type="button" className={linkButton} onClick={() => openSignIn()}>SIGN IN</button>
      )}
      {signInOpen && !user && <SignInDialog />}
    </>
  );
}
