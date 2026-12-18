import { useState } from "react";
import { AnnouncerProvider } from "./components/Announcer.js";
import { Library } from "./components/Library.js";
import { SessionGate } from "./components/SessionGate.js";
import { StatusChip } from "./components/StatusChip.js";
import { StatusProvider } from "./components/StatusProvider.js";
import { useSession } from "./hooks/useSession.js";

/**
 * The page shell: the library, or why it isn't shown. The PC status needs a
 * sign-in (the api refuses it otherwise), so it is asked for and shown only
 * once signed in.
 */
export function App() {
  const { session, retry } = useSession();
  const signedIn = session.state === "signed-in";
  // Phones: the details cover the page, so everything behind them is inert.
  const [covered, setCovered] = useState(false);
  return (
    <StatusProvider enabled={signedIn}>
      <AnnouncerProvider>
        <div className="flex min-h-dvh flex-col">
          {signedIn ? (
            <a
              href="#files"
              inert={covered}
              className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-black"
            >
              Skip to files
            </a>
          ) : null}
          <header
            inert={covered}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/10 px-4 py-3"
          >
            <h1 className="text-sm font-light uppercase tracking-[0.35em] text-neutral-100">Archive</h1>
            {signedIn ? (
              <div className="flex min-w-0 items-center gap-3">
                <StatusChip />
                <span className="hidden truncate text-xs text-white/55 sm:inline">{session.account.email}</span>
              </div>
            ) : null}
          </header>
          {signedIn ? (
            <Library account={session.account} onCover={setCovered} />
          ) : (
            <SessionGate session={session} onRetry={retry} />
          )}
        </div>
      </AnnouncerProvider>
    </StatusProvider>
  );
}
