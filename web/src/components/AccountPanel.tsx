import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Account, accountName, ROLE_LABELS } from "../contract/accounts.js";
import { SMALL_QUERY, useMediaQuery } from "../hooks/useMediaQuery.js";
import type { SignOut } from "../hooks/useSignOut.js";
import { SignOutError } from "./SessionGate.js";
import { buttonClass, focusRingClass } from "./ui.js";

/** app.gahyki.com's status line while its Sign out is out. */
const SIGNING_OUT = "Signing out…";

/** A person, head over shoulders, in the glyphs' thin strokes. */
function PersonGlyph({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round">
        <circle cx="12" cy="8.5" r="3.5" />
        <path d="M5 19.5c1.3-3.6 3.9-5.5 7-5.5s5.7 1.9 7 5.5" />
      </g>
    </svg>
  );
}

/**
 * The header's Account button and the panel it shows under it, with what app.gahyki.com's Account tab shows: the name
 * when the account has both, the email, the role, then Sign out, which reads the email. Under them, as on
 * app.gahyki.com, a status line says "Signing out…" while Sign out is out; the answer clears it, and a failed one's
 * error takes its place. Escape, a click or tap outside, or focus moving to another control closes the panel. A
 * failed Sign out opens it, so the error shows, when focus is on the button, in the panel or nowhere; elsewhere the
 * panel could cover the focused control, so only screen readers hear the error until the panel opens.
 */
export function AccountPanel({ account, signOut }: { account: Account; signOut: SignOut }) {
  const phone = !useMediaQuery(SMALL_QUERY);
  const panelId = useId();
  const emailId = useId();
  const errorId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [lastError, setLastError] = useState(signOut.error);
  const [unseen, setUnseen] = useState<string | null>(null);
  if (signOut.error !== lastError) {
    setLastError(signOut.error);
    const active = document.activeElement;
    if (signOut.error && (!active || active === document.body || rootRef.current?.contains(active))) {
      setOpen(true);
    }
    setUnseen(signOut.error);
  }
  if (open && unseen) {
    setUnseen(null);
  }

  // An error that came while it was closed may sit below a short panel's fold.
  useLayoutEffect(() => {
    if (open) {
      panelRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [open]);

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
        <PersonGlyph size={phone ? 22 : 18} />
      </button>
      <section
        ref={panelRef}
        id={panelId}
        aria-label="Account"
        hidden={!open}
        // As tall as the window leaves under the button, scrolling past that, as in a desktop zoomed to 400%.
        className="absolute top-full right-0 z-30 mt-2 max-h-[calc(100dvh-5rem)] w-[min(18rem,calc(100vw-2rem))] scroll-py-4 overflow-y-auto overscroll-contain rounded-lg border border-white/15 bg-neutral-950/95 p-4 backdrop-blur-sm forced-colors:bg-[Canvas] sm:w-64"
      >
        <div className="flex flex-col gap-4 sm:gap-3">
          <div className="flex flex-col gap-2 text-xs uppercase tracking-[0.25em] text-white/55 sm:gap-1 sm:text-[11px] sm:tracking-[0.2em]">
            {name ? <p className={value}>{name}</p> : null}
            <p id={emailId} className={value}>
              {account.email}
            </p>
            <p>{ROLE_LABELS[account.role]}</p>
          </div>
          <button
            type="button"
            aria-disabled={signOut.pending}
            aria-describedby={signOut.error ? `${emailId} ${errorId}` : emailId}
            onClick={() => {
              if (!signOut.pending) {
                signOut.signOut();
              }
            }}
            // Under forced colors, aria-disabled is GrayText at full strength, not dimmed.
            className={`${buttonClass} w-full aria-disabled:not-forced-colors:opacity-40 aria-disabled:forced-colors:border-[color:GrayText] aria-disabled:forced-colors:text-[color:GrayText] sm:w-auto sm:self-start`}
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
      {unseen ? (
        <p className="sr-only" role="alert">
          {unseen}
        </p>
      ) : null}
    </div>
  );
}
