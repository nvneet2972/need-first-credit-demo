/**
 * Mock data-source adapters, one per source in engine/sources.ts (D8).
 * Each stands in for a real integration (bureau, Account Aggregator, EPFO,
 * GSTN, …) and answers from the synthetic persona the case was opened from,
 * dated relative to the demo session's start. A source with no record for
 * the customer answers "not found", as a real one would.
 */
import { payloadSchemas, type Payloads, type Source } from "@/engine";
import { buildPersonas, isPersonaId, type PersonaId } from "@/sim/personas";

export type AdapterRequest = { personaTemplate: string; sessionStart: string };
export type AdapterResult<S extends Source> = { found: true; payload: Payloads[S] } | { found: false; reason: string };
export type Adapter<S extends Source> = (req: AdapterRequest) => AdapterResult<S>;

function fromPersona<S extends Source>(source: S): Adapter<S> {
  return ({ personaTemplate, sessionStart }) => {
    if (!isPersonaId(personaTemplate)) return { found: false, reason: `no synthetic customer "${personaTemplate}"` };
    const f = buildPersonas(sessionStart)[personaTemplate as PersonaId].fetches.find((x) => x.source === source);
    if (!f) return { found: false, reason: `no ${source} record for this customer` };
    // Validate against the source's schema, as a real adapter would its vendor's response.
    return { found: true, payload: payloadSchemas[source].parse(f.payload) as Payloads[S] };
  };
}

/** Exhaustive over SOURCES: adding a source without an adapter fails to compile. */
export const ADAPTERS: { [S in Source]: Adapter<S> } = {
  bureau: fromPersona("bureau"),
  commercial_bureau: fromPersona("commercial_bureau"),
  aa_statements: fromPersona("aa_statements"),
  epfo_salary: fromPersona("epfo_salary"),
  itr: fromPersona("itr"),
  gst: fromPersona("gst"),
  land_records: fromPersona("land_records"),
  udyam: fromPersona("udyam"),
  bank_internal: fromPersona("bank_internal"),
};

export function fetchFromSource<S extends Source>(source: S, req: AdapterRequest): AdapterResult<S> {
  return ADAPTERS[source](req);
}
