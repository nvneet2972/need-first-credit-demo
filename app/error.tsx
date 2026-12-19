"use client";

/** Any page that fails to load, most often because the database cannot be reached. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="cases">
      <div className="panel">
        <h1>This page could not load</h1>
        <p>
          The app could not reach its database or sign-in service. If you are running locally, check that Docker is running and{" "}
          <code>supabase start</code> has finished, then try again.
        </p>
        <button type="button" onClick={reset}>
          Try again
        </button>
      </div>
    </main>
  );
}
