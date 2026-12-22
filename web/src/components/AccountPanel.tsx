import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Account, accountName, ROLE_LABELS } from "../contract/accounts.js";
import type { SignOut } from "../hooks/useSignOut.js";
import { useAnnounce } from "./Announcer.js";
import { SignOutError } from "./SessionGate.js";
import { busyButtonClass, focusRingClass } from "./ui.js";

/** app.gahyki.com's status line while its Sign out is out. */
const SIGNING_OUT = "Signing out…";
/** app.gahyki.com's landing, where Back to app.gahyki.com goes. */
const APP_GAHYKI_URL = "https://app.gahyki.com/";

/** A person, head over shoulders, in the glyphs' thin strokes; larger on phones, as its button is. */
function PersonGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-[22px] sm:size-[18px]" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round">
        <circle cx="12" cy="8.5" r="3.5" />
        <path d="M5 19.5c1.3-3.6 3.9-5.5 7-5.5s5.7 1.9 7 5.5" />
      </g>
    </svg>
  );
}

/**
 * The header's Account button and the panel it shows under it, with what app.gahyki.com's Account tab shows: the name
 * when the account has both, the email, the role, then Sign out, which reads the email; above Sign out, a link back to
 * app.gahyki.com, in the same tab, that looks like it and does nothing while it is out, since leaving then would cut
 * the sign-out off before its answer clears the session. Under them, as on app.gahyki.com, a status line says
 * "Signing out…" while Sign out is out; the answer clears it, and a failed one's error takes its place. Escape, a
 * click or tap outside, or focus moving to another control closes the panel. A failed Sign out opens it, so the error
 * shows, when focus is on the button, in the panel or nowhere. Elsewhere the panel could cover the focused control,
 * and behind a phone's details the header is inert, so then the page's live region says that Sign out didn't work,
 * and why, and the panel shows it once opened.
 */
export function AccountPanel({ account, signOut }: { account: Account; signOut: SignOut }) {
  const announce = useAnnounce();
  const panelId = useId();
  const emailId = useId();
  const errorId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [lastError, setLastError] = useState(signOut.error);
  // The last error, if the panel couldn't show it when it came.
  const [unseen, setUnseen] = useState<string | null>(null);
  if (signOut.error !== lastError) {
    setLastError(signOut.error);
    const active = document.activeElement;
    // Focus on the button, in the panel or nowhere, and no phone's details over the header, which makes it inert.
    const showable =
      (!active || active === document.body || rootRef.current?.contains(active)) && !rootRef.current?.closest("[inert]");
    if (signOut.error && showable) {
      setOpen(true);
    }
    setUnseen(showable ? null : signOut.error);
  }

  // The page's live region is outside the header, so it is heard while a phone's details cover the page too.
  useEffect(() => {
    if (unseen) {
      announce(`Sign out didn't work. ${unseen}`);
    }
  }, [unseen, announce]);

  // The line under Sign out, by role: Signing out…, then a failure's error. Either can sit below a short panel's
  // fold, when it comes or when the panel opens.
  const line = signOut.pending ? "status" : signOut.error ? "alert" : null;
  useLayoutEffect(() => {
    if (open && line) {
      panelRef.current?.querySelector(`[role="${line}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [open, line]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const outside = (target: EventTarget | null) => target instanceof Node && !rootRef.current?.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) {
        setOpen(false);
      }
    };
    // Focus going nowhere, as when the window loses it, fires none.
    const onFocusIn = (event: FocusEvent) => {
      if (outside(event.target)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, { capture: true });
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open]);

  const name = accountName(account);
  // Sign out's look, which the link back shares, dimmed while Sign out is out; a label too long for one line stays
  // centered.
  const control = `${busyButtonClass} w-full text-center sm:w-auto sm:self-start`;
  const value = "font-light normal-case tracking-normal text-white wrap-anywhere text-base sm:text-sm";
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Account"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((was) => !was)}
        className={`flex size-11 items-center justify-center rounded-full border backdrop-blur-sm transition-colors motion-reduce:transition-none forced-colors:bg-[Canvas] sm:size-9 ${focusRingClass} ${
          open ? "border-white/40 bg-black/70 text-white" : "border-white/15 bg-black/50 text-white/70 hover:border-white/40 hover:text-white"
        }`}
      >
        <PersonGlyph />
      </button>
      <section
        ref={panelRef}
        id={panelId}
        aria-label="Account"
        hidden={!open}
        // As tall as the window leaves under the button, scrolling past that, as in a desktop zoomed to 400%.
        className="absolute top-full right-0 z-30 mt-2 max-h-[calc(100dvh-5rem)] w-[min(18rem,calc(100vw-2rem))] scroll-py-4 overflow-y-auto overscroll-contain rounded-lg border border-white/15 bg-neutral-950/95 p-4 backdrop-blur-sm forced-colors:bg-[Canvas]"
      >
        <div className="flex flex-col gap-4 sm:gap-3">
          <div className="flex flex-col gap-2 text-xs uppercase tracking-[0.25em] text-white/55 sm:gap-1 sm:text-[11px] sm:tracking-[0.2em]">
            {name ? <p className={value}>{name}</p> : null}
            <p id={emailId} className={value}>
              {account.email}
            </p>
            <p>{ROLE_LABELS[account.role]}</p>
          </div>
          <a
            href={APP_GAHYKI_URL}
            aria-disabled={signOut.pending}
            onClick={(event) => {
              if (signOut.pending) {
                event.preventDefault();
              }
            }}
            className={control}
          >
            Back to app.gahyki.com
          </a>
          <button
            type="button"
            aria-disabled={signOut.pending}
            aria-describedby={signOut.error ? `${emailId} ${errorId}` : emailId}
            onClick={() => {
              if (!signOut.pending) {
                signOut.signOut();
              }
            }}
            className={control}
          >
            Sign out
          </button>
        </div>
        {/* There before any text, so screen readers hear it when the text comes. */}
        <p role="status" className="pt-4 text-xs text-white/60 empty:pt-0 sm:pt-3">
          {signOut.pending ? SIGNING_OUT : null}
        </p>
        <SignOutError signOut={signOut} id={errorId} className="pt-4 sm:pt-3" />
      </section>
    </div>
  );
}
