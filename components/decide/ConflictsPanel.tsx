import { conflictInsights } from "@/lib/baseline";
import type { DecideCase } from "@/lib/decide-case";

export function ConflictsPanel({ fc }: { fc: DecideCase }) {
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
