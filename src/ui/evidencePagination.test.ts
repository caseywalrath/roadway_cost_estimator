import { describe, expect, it } from "vitest";
import { EVIDENCE_PAGE_SIZE, getEvidencePage } from "./evidencePagination";

describe("getEvidencePage", () => {
  it("uses 100-row pages and clamps boundaries", () => {
    expect(EVIDENCE_PAGE_SIZE).toBe(100);
    expect(getEvidencePage(235, 1)).toEqual({ page: 1, pageCount: 3, start: 100, end: 200 });
    expect(getEvidencePage(235, 20)).toEqual({ page: 2, pageCount: 3, start: 200, end: 235 });
    expect(getEvidencePage(235, -1)).toEqual({ page: 0, pageCount: 3, start: 0, end: 100 });
    expect(getEvidencePage(0, 20)).toEqual({ page: 0, pageCount: 1, start: 0, end: 0 });
  });

  it("normalizes fractional and nonfinite page inputs", () => {
    expect(getEvidencePage(235, 1.9).page).toBe(1);
    expect(getEvidencePage(235, Number.NaN).page).toBe(0);
    expect(getEvidencePage(235, Number.POSITIVE_INFINITY).page).toBe(0);
  });
});
