"use client";

/** Last resort when the root layout itself fails (for example, the database is down while signed in). */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 560, margin: "64px auto", padding: "0 16px" }}>
        <h1>The demo could not load</h1>
        <p>The app could not reach its database or sign-in service. Check that they are running, then try again.</p>
        <button type="button" onClick={reset}>
          Try again
        </button>
      </body>
    </html>
  );
}
