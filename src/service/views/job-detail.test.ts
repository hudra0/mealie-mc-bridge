import { describe, expect, it } from "vitest";
import { storedNotes } from "./job-detail.js";

describe("storedNotes", () => {
  it("takes the converter's list of review hints, which owns the hints and their cap", () => {
    const result = { reviewHints: ["A", "B"], warnings: ["W"], recipe: { reviewHints: ["C"] } };
    expect(storedNotes({ conversion: { sourceHash: "x", result } })).toEqual({
      hints: ["A", "B"],
      warnings: ["W"],
    });
  });

  it("falls back to the recipe's hints for a stored result without a list", () => {
    const result = { warnings: [], recipe: { reviewHints: ["C", "C"] } };
    expect(storedNotes({ conversion: { sourceHash: "x", result } }).hints).toEqual(["C"]);
    expect(storedNotes({ conversion: null })).toEqual({ hints: [], warnings: [] });
  });
});
