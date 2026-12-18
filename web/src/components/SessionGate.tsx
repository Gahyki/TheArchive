import { SIGN_IN_PATH } from "../auth.js";
import type { Session } from "../hooks/useSession.js";
import { buttonClass, primaryButtonClass } from "./ui.js";

/** What the page shows instead of the library when nobody admitted is signed in. */
export function SessionGate({ session, onRetry }: { session: Exclude<Session, { state: "signed-in" }>; onRetry: () => void }) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md space-y-4 text-center">
        {session.state === "loading" ? (
          <p className="text-sm text-white/50">Loading…</p>
        ) : session.state === "signed-out" ? (
          <>
            <h2 className="text-lg font-light text-white">You're not signed in</h2>
            <p className="text-sm text-white/60">Archive uses your app.gahyki.com account.</p>
            {SIGN_IN_PATH ? (
              <a href={SIGN_IN_PATH} className={primaryButtonClass}>
                Sign in
              </a>
            ) : (
              <p className="text-sm text-white/55">Sign-in isn't set up yet.</p>
            )}
          </>
        ) : session.state === "refused" ? (
          <>
            <h2 className="text-lg font-light text-white">Archive is for premium accounts</h2>
            <p className="text-sm text-white/60">Your account doesn't include Archive.</p>
          </>
        ) : (
          <>
            <h2 className="text-lg font-light text-white">Archive didn't load</h2>
            <p className="text-sm text-white/60">{session.message}</p>
            <button type="button" onClick={onRetry} className={buttonClass}>
              Try again
            </button>
          </>
        )}
      </div>
    </main>
  );
}
