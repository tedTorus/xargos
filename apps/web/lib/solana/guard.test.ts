// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEMO_USDC_MINT, GUARD_PROGRAM_ID } from "./guard";

/** The values the backend is configured with (`.env.example` at the repo root). */
function envExample(key: string): string | undefined {
  const text = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
  return text.match(new RegExp(`^${key}=(\\S+)$`, "m"))?.[1];
}

// If the backend moves to another guard or mint, the agent must not follow it from the response:
// this test fails and the change goes through a PR of the web.
describe("pinned guard values", () => {
  it("are the guard and the demo USDC mint the backend uses", () => {
    expect(GUARD_PROGRAM_ID).toBe(envExample("GUARD_PROGRAM_ID"));
    expect(DEMO_USDC_MINT).toBe(envExample("DEMO_USDC_MINT"));
  });
});
