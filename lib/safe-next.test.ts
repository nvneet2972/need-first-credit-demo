import { describe, expect, test } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext: after sign-in, only a path on this site", () => {
  test.each([
    ["/cases/abc/decide", "/cases/abc/decide"],
    ["/queue?tab=1#x", "/queue?tab=1#x"],
    ["/", "/"],
  ])("keeps %s", (input, out) => expect(safeNext(input)).toBe(out));

  test.each([
    "//evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r/evil.com",
    "/\\evil.com",
    "/\t\\evil.com",
    "https://evil.com",
    "evil.com",
    "/login",
    "/login?next=/x",
    "/" + "a".repeat(600),
    "",
    undefined,
    42,
  ])("refuses %j", (input) => expect(safeNext(input)).toBe("/"));
});
