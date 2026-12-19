import type { DecideCase } from "@/lib/decide-case";
import { humanize, rupees } from "@/lib/format";

export function NeedPanel({ fc }: { fc: DecideCase }) {
  const { decision, policy } = fc;
  const nl = fc.needLine;
  const name = (id: string | null | undefined) => policy.products.find((p) => p.id === id)?.name ?? null;
  const named = nl.named_product;
  const namedId = nl.named_product_id;
  const offered = decision.offered ? decision.offered.product_id : null;
  const redirect = offered !== null && namedId !== null && offered !== namedId;

  let decides: string;
  if (offered) decides = name(offered) ?? offered;
  else if (decision.outcome === "refer") decides = "a credit officer's review";
  else if (decision.outcome === "need_more_data") decides = "more data first";
  else decides = "no product (declined)";

  const namedSpec = policy.products.find((p) => p.id === namedId);
  const offeredSpec = policy.products.find((p) => p.id === offered);
  const why =
    redirect && offeredSpec?.secured && namedSpec && !namedSpec.secured
      ? `A secured ${offeredSpec.name.toLowerCase()} is usually cheaper than an unsecured ${namedSpec.name.toLowerCase()} (SOP §3a).`
      : null;

  return (
    <section className="panel" aria-labelledby="need-h">
      <h2 id="need-h">
        Need line {fc.lineNo} of {fc.lineCount} · Borrow
      </h2>
      <blockquote className="verbatim">{fc.verbatim ? `“${fc.verbatim}”` : "(the customer's words were erased)"}</blockquote>
      <p className="redirect">
        Customer named: <strong>{named ? (name(namedId) ?? `“${named}”`) : "no product"}</strong>
        {named && !namedId ? <span className="muted"> (not a catalog product; recorded as said)</span> : null}
        <span aria-hidden="true"> → </span>
        Need decides: <strong>{decides}</strong>
        {redirect ? <span className="tag">product-first redirect</span> : null}
      </p>
      <p className="muted">
        Purpose = {humanize(nl.purpose)} · amount {rupees(nl.amount)}
        {nl.tenure_months ? ` · ${nl.tenure_months} months` : " · no tenure stated"}
        {nl.asset_price ? ` · asset price ${rupees(nl.asset_price)}` : ""}
        {nl.own_contribution ? ` · own funds ${rupees(nl.own_contribution)}` : ""}
        {why ? <> · {why}</> : null}
      </p>
      {fc.proves ? (
        <p className="muted small">
          {fc.title}. Proves: {fc.proves}.
        </p>
      ) : null}
    </section>
  );
}
