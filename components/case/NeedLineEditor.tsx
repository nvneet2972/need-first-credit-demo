"use client";
import { COLLATERAL_TYPES, PRODUCT_IDS, PURPOSES } from "@/engine/products";
import { humanize, PRODUCT_NAMES, rupees } from "@/lib/format";

/** One need line as the form holds it: text inputs, converted on save. */
export type LineDraft = {
  purpose: string;
  named_product: string;
  named_product_id: string;
  amount: string;
  tenure_months: string;
  asset_price: string;
  own_contribution: string;
  collateral_type: string;
  collateral_value: string;
  collateral_stock: string;
  collateral_debtors: string;
};

export const EMPTY_LINE: LineDraft = {
  purpose: "",
  named_product: "",
  named_product_id: "",
  amount: "",
  tenure_months: "",
  asset_price: "",
  own_contribution: "",
  collateral_type: "",
  collateral_value: "",
  collateral_stock: "",
  collateral_debtors: "",
};

const digits = (s: string) => s.replace(/[^\d]/g, "");
export const toInt = (s: string): number | null => (digits(s) === "" ? null : Number(digits(s)));

/** What still has to be filled before the line can be saved. */
export function lineGaps(l: LineDraft): string[] {
  const gaps: string[] = [];
  if (!l.purpose) gaps.push("purpose");
  if (!toInt(l.amount)) gaps.push("amount");
  if (toInt(l.collateral_value) !== null && !l.collateral_type) gaps.push("collateral type");
  return gaps;
}

function Money({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const n = toInt(value);
  return (
    <label className="field">
      <span>{label}</span>
      <input inputMode="numeric" value={value} onChange={(e) => onChange(digits(e.target.value))} placeholder="₹" />
      <span className="field-hint">{n !== null ? rupees(n) : (hint ?? "\u00a0")}</span>
    </label>
  );
}

export function NeedLineEditor({ lines, onChange }: { lines: LineDraft[]; onChange: (lines: LineDraft[]) => void }) {
  const set = (i: number, patch: Partial<LineDraft>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="line-editor">
      {lines.map((l, i) => (
        <fieldset key={i} className="line-card">
          <legend>
            Need line {i + 1}
            {lines.length > 1 ? (
              <button type="button" className="link" onClick={() => onChange(lines.filter((_, j) => j !== i))}>
                Remove
              </button>
            ) : null}
          </legend>
          <div className="field-grid">
            <label className="field">
              <span>Purpose (the need)</span>
              <select value={l.purpose} onChange={(e) => set(i, { purpose: e.target.value })} required>
                <option value="">Choose…</option>
                {PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {humanize(p)}
                  </option>
                ))}
              </select>
            </label>
            <Money label="Amount to borrow" value={l.amount} onChange={(v) => set(i, { amount: v })} hint="required" />
            <label className="field">
              <span>Tenure (months)</span>
              <input inputMode="numeric" value={l.tenure_months} onChange={(e) => set(i, { tenure_months: digits(e.target.value) })} />
              <span className="field-hint">{toInt(l.tenure_months) ? `${(toInt(l.tenure_months)! / 12).toFixed(1)} years` : "\u00a0"}</span>
            </label>
            <label className="field">
              <span>Product the customer named (their words)</span>
              <input value={l.named_product} maxLength={120} onChange={(e) => set(i, { named_product: e.target.value })} />
              <span className="field-hint">recorded as said; the need decides the product</span>
            </label>
            <label className="field">
              <span>…which is our</span>
              <select value={l.named_product_id} onChange={(e) => set(i, { named_product_id: e.target.value })}>
                <option value="">none / no match</option>
                {PRODUCT_IDS.map((p) => (
                  <option key={p} value={p}>
                    {PRODUCT_NAMES[p]}
                  </option>
                ))}
              </select>
            </label>
            <Money label="Price of what is being bought" value={l.asset_price} onChange={(v) => set(i, { asset_price: v })} />
            <Money label="Customer's own money towards it" value={l.own_contribution} onChange={(v) => set(i, { own_contribution: v })} />
            <label className="field">
              <span>Security offered</span>
              <select value={l.collateral_type} onChange={(e) => set(i, { collateral_type: e.target.value })}>
                <option value="">none</option>
                {COLLATERAL_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {humanize(c)}
                  </option>
                ))}
              </select>
            </label>
            {l.collateral_type ? <Money label="Its declared value" value={l.collateral_value} onChange={(v) => set(i, { collateral_value: v })} /> : null}
            {l.collateral_type === "stock_debtors" ? (
              <>
                <Money label="Stock" value={l.collateral_stock} onChange={(v) => set(i, { collateral_stock: v })} />
                <Money label="Debtors under 90 days" value={l.collateral_debtors} onChange={(v) => set(i, { collateral_debtors: v })} />
              </>
            ) : null}
          </div>
        </fieldset>
      ))}
      {lines.length < 6 ? (
        <button type="button" onClick={() => onChange([...lines, { ...EMPTY_LINE }])}>
          Add another need line
        </button>
      ) : null}
    </div>
  );
}
