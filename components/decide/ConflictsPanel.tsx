import { conflictInsights, type FixtureCase } from "@/lib/fixture-case";

export function ConflictsPanel({ fc }: { fc: FixtureCase }) {
  const items = conflictInsights(fc.insightSheet);
  return (
    <section className="panel" aria-labelledby="conflicts-h">
      <h2 id="conflicts-h">Conflicts ({items.length})</h2>
      {items.length === 0 ? (
        <p className="muted">None: declared and verified values agree.</p>
      ) : (
        <ul className="reasons">
          {items.map((i) => (
            <li key={i.key}>
              <strong>{i.title}.</strong> {i.detail}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
