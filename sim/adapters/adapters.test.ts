import { describe, expect, test } from "vitest";
import { SOURCES } from "@/engine";
import { buildPersonas, PERSONA_IDS } from "@/sim/personas";
import { ADAPTERS, fetchFromSource } from "./index";

const sessionStart = "2026-12-19T03:30:00.000Z";

describe("mock source adapters (D8)", () => {
  test("one adapter per source", () => {
    expect(Object.keys(ADAPTERS).sort()).toEqual([...SOURCES].sort());
  });

  test.each(PERSONA_IDS)("%s: every source answers with the persona's data, or not found", (id) => {
    const persona = buildPersonas(sessionStart)[id];
    for (const source of SOURCES) {
      const r = fetchFromSource(source, { personaTemplate: id, sessionStart });
      const expected = persona.fetches.find((f) => f.source === source);
      if (expected) expect(r).toEqual({ found: true, payload: expected.payload });
      else expect(r.found).toBe(false);
    }
  });

  test("an unknown customer is not found, never an error", () => {
    expect(fetchFromSource("bureau", { personaTemplate: "nobody", sessionStart }).found).toBe(false);
  });
});
