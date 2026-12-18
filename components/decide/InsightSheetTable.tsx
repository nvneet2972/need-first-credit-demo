import { SOURCE_LABELS, type Insight } from "@/engine";
import type { FixtureCase } from "@/lib/fixture-case";
import { pct, rupees } from "@/lib/format";

function value(i: Insight): string {
  if (i.value === null) return i.unit === "score" ? "no history" : "—";
  switch (i.unit) {
    case "rupees":
      return rupees(i.value as number);
    case "ratio":
      return pct(i.value as number, 1);
    case "months":
      return `${i.value} months`;
    case "flag":
      return i.value ? "yes" : "no";
    default:
      return String(i.value);
  }
}

export function InsightSheetTable({ fc }: { fc: FixtureCase }) {
  const rows = fc.insightSheet.insights;
  return (
    <details className="panel insight-sheet">
      <summary>
        <h2>Insight sheet · {rows.length} insights (step 5)</h2>
      </summary>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Insight</th>
              <th scope="col">Value</th>
              <th scope="col">Source</th>
              <th scope="col">Label</th>
              <th scope="col">As of</th>
              <th scope="col">Flag</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.key} className={i.label === "conflicting" ? "conflict" : undefined}>
                <th scope="row">
                  {i.title}
                  {i.detail ? <span className="cell-sub">{i.detail}</span> : null}
                </th>
                <td>{value(i)}</td>
                <td>{i.sources.length ? i.sources.map((s) => SOURCE_LABELS[s]).join(", ") : "KYC"}</td>
                <td>
                  <span className={`label label-${i.label}`}>{i.label.replace("_", " ")}</span>
                </td>
                <td>{i.data_as_of ?? "—"}</td>
                <td>{i.flag ? i.flag.replace(/_/g, " ") : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
