// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { AppData, EvidenceResult } from "../data/schema";
import { COLORADO_NON_CDOT_PROJECT, COLORADO_STATEWIDE_OR_UNASSIGNED_DISTRICT } from "../matching/buildEvidenceResult";
import { readEvidenceFiltersFromForm, renderResults } from "./renderResults";

const result = {
  query: {
    state: "CO",
    agencyId: "CDOT",
    agencyItemId: "item",
    countyRegion: "",
    workType: "",
    estimateYear: 0,
    sourceScope: "all",
    priceTypeScope: "all",
    itemCode: "101",
    description: "Test item",
    unit: "EACH",
    quantity: null
  },
  filters: {
    sourceType: "all",
    geography: "",
    districts: [],
    letDateMin: null,
    letDateMax: null,
    yearMin: null,
    yearMax: null,
    quantityMin: null,
    quantityMax: null,
    priceMin: null,
    priceMax: null,
    unit: ""
  },
  sort: { key: "projectNumber", direction: "asc" },
  interpretedDescription: "Test item",
  allExactRows: [],
  filteredRows: [{
    rowId: "row",
    contract: null,
    project: null,
    source: null,
    agencyItemId: "item",
    itemCode: "101",
    descriptionRaw: "Test item",
    unit: "EACH",
    quantity: 1,
    dateBasis: "2025",
    awardedBidUnitPrice: 10,
    averageBidUnitPrice: null,
    engineerEstimateUnitPrice: null,
    bidderDetailKey: "",
    hasBidderDetails: false,
    hasSourceDetails: false,
    observationIds: []
  }],
  unitExcludedCount: 0,
  availableUnits: ["EACH"],
  availableDistricts: ["1", COLORADO_STATEWIDE_OR_UNASSIGNED_DISTRICT, COLORADO_NON_CDOT_PROJECT],
  stats: null,
  notes: []
} as unknown as EvidenceResult;

const data = {
  stateConfig: {
    code: "CO",
    capabilities: {
      periodPriceHistory: false,
      districtFilter: true,
      engineerEstimate: true
    },
    sourceTypeLabels: {}
  },
  lettings: [{ lettingDate: "1997-04-15" }],
  contracts: [],
  observations: [{}]
} as unknown as AppData;

const historyResult = { query: {}, allExactRows: [] } as never;

function renderPagedResult(
  rowCount: number,
  page: number,
  excluded = new Set<string>(),
  selectedBidderDetailKey: string | null = null,
  appData = data
): HTMLDivElement {
  const rows = Array.from({ length: rowCount }, (_, index) => ({
    ...result.filteredRows[0],
    rowId: `row-${index}`,
    bidderDetailKey: `detail-${index}`,
    descriptionRaw: `Test item row ${index}`
  }));
  const count = rowCount - excluded.size;
  const stats = { count, low: 10, p25: 10, median: 10, average: 10, p75: 10, high: 10 } as never;
  const root = document.createElement("div");
  root.innerHTML = renderResults(
    { ...result, filteredRows: rows, allExactRows: rows },
    false, true, appData, selectedBidderDetailKey, excluded, count, excluded.size,
    stats, { awarded: stats, average: null, engineer: null },
    false, null, null, "", historyResult, null, null, page
  );
  return root;
}

describe("renderResults", () => {
  it("renders only the first 100 evidence rows while keeping full-result summaries", () => {
    const root = renderPagedResult(235, 0, new Set(["row-0", "row-220"]));
    const tableRows = root.querySelectorAll(".matching-projects-table tbody tr");
    expect(tableRows).toHaveLength(100);
    expect(tableRows[0].textContent).toContain("Test item row 0");
    expect(tableRows[99].textContent).toContain("Test item row 99");
    expect(root.querySelector(".evidence-page-count")?.textContent).toBe("Showing 1–100 of 235 matching rows");
    expect(root.querySelector<HTMLButtonElement>('[data-evidence-page="0"]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-evidence-page="1"]')?.disabled).toBe(false);
    expect(root.querySelector(".summary-table tbody tr td")?.textContent).toBe("233");
    expect(root.querySelector<HTMLInputElement>('[data-exclude-row-id="row-0"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLButtonElement>("#download-matching-projects-csv")?.disabled).toBe(false);
  });

  it("renders the next and final slices with the correct navigation boundaries", () => {
    const middle = renderPagedResult(235, 1);
    const middleRows = middle.querySelectorAll(".matching-projects-table tbody tr");
    expect(middleRows).toHaveLength(100);
    expect(middleRows[0].textContent).toContain("Test item row 100");
    expect(middleRows[99].textContent).toContain("Test item row 199");
    expect(middle.querySelector(".evidence-page-count")?.textContent).toBe("Showing 101–200 of 235 matching rows");

    const final = renderPagedResult(235, 2);
    const finalRows = final.querySelectorAll(".matching-projects-table tbody tr");
    expect(finalRows).toHaveLength(35);
    expect(finalRows[0].textContent).toContain("Test item row 200");
    expect(finalRows[34].textContent).toContain("Test item row 234");
    expect(final.querySelector(".evidence-page-count")?.textContent).toBe("Showing 201–235 of 235 matching rows");
    expect(final.querySelector<HTMLButtonElement>('[data-evidence-page="1"]')?.disabled).toBe(false);
    expect(final.querySelector<HTMLButtonElement>('[data-evidence-page="2"]')?.disabled).toBe(true);
  });

  it("clamps a stale page after filtering and omits navigation for a single page", () => {
    const root = renderPagedResult(12, 8);
    expect(root.querySelectorAll(".matching-projects-table tbody tr")).toHaveLength(12);
    expect(root.querySelector(".evidence-page-count")?.textContent).toBe("Showing 1–12 of 12 matching rows");
    expect(root.querySelector("[data-evidence-page]")).toBeNull();
    const empty = renderPagedResult(0, 8);
    expect(empty.querySelector(".matching-projects-table")).toBeNull();
    expect(empty.querySelector(".evidence-page-count")).toBeNull();
  });

  it("finds bidder detail in the full result even when the row is on another page", () => {
    const appData = {
      ...data,
      bidderItemsByRowKey: new Map([["detail-210", [{ bidId: "bid-one", unitPrice: 10, extendedPrice: 10 }]]]),
      bidderBidsByProjectId: new Map()
    } as unknown as AppData;
    const root = renderPagedResult(235, 0, new Set(), "detail-210", appData);
    expect(root.querySelectorAll(".matching-projects-table tbody tr")).toHaveLength(100);
    expect(root.querySelector(".bidder-modal")?.textContent).toContain("Test item row 210");
    expect(root.querySelectorAll(".bidder-detail-table tbody tr")).toHaveLength(1);
  });

  it("uses the sticky-results scroll region for matching project tables", () => {
    const html = renderResults(
      result,
      false,
      false,
      data,
      null,
      new Set(),
      1,
      0,
      null,
      { awarded: null, average: null, engineer: null },
      false,
      null,
      null,
      "",
      historyResult,
      null
    );

    expect(html).toContain('class="table-scroll table-scroll--sticky-results"');
    expect(html).toContain('<table class="evidence-table matching-projects-table">');
    expect(html).toContain('<th class="evidence-exclude-header">Exclude</th>');
    expect(html).toContain("Location");
    expect(html).toContain('placeholder="Project, county, route, or location"');
    expect(html).toContain('<span>Dist.</span>');
    expect(html).toContain('<span>Bids</span>');
    expect(html).toContain('<span>Qty.</span>');
    expect(html).toContain('aria-label="Sort by District ascending"');
    expect(html).toContain('aria-label="Sort by Bid count ascending"');
    expect(html).toContain('aria-label="Sort by Quantity ascending"');
    expect(html).toContain('<span>Awarded Price</span>');
    expect(html).toContain('<span>Average Price</span>');
    expect(html).toContain('<span>Engineer Estimate</span>');
    expect(html).toContain("Price range");
    expect(html).toContain('name="priceMin"');
    expect(html).toContain('name="priceMax"');
    expect(html).toContain("Statewide / unassigned");
    expect(html).toContain("Non-CDOT project");
    expect(html).not.toContain(">Apply</button>");
    expect(html).toContain('<legend>Let date</legend>');
    expect(html).toContain('<input name="letDateMin" type="date" min="1997-04-15" max="1997-04-15" value="" />');
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    expect(html).toContain(`<input name="letDateMax" type="date" min="1997-04-15" max="${todayIso}" value="" />`);
  });

  it("reads the Awarded Price bounds from the filter form", () => {
    const form = document.createElement("form");
    form.innerHTML = `
      <input name="sourceType" value="all" />
      <input name="geography" value="" />
      <input name="letDateMin" value="2024-01-01" />
      <input name="letDateMax" value="2024-06-30" />
      <input name="quantityMin" value="" />
      <input name="quantityMax" value="" />
      <input name="priceMin" value="12.5" />
      <input name="priceMax" value="125" />
      <select name="unit"><option value="CY" selected>CY</option></select>
    `;

    const filters = readEvidenceFiltersFromForm(form, result.filters);

    expect(filters.priceMin).toBe(12.5);
    expect(filters.priceMax).toBe(125);
    expect(filters.letDateMin).toBe("2024-01-01");
    expect(filters.letDateMax).toBe("2024-06-30");
    expect(filters.yearMin).toBeNull();
    expect(filters.yearMax).toBeNull();
  });

  it("labels active letting-date bounds with readable dates", () => {
    const dateResult = {
      ...result,
      filters: { ...result.filters, letDateMin: "2024-01-01", letDateMax: "2024-06-30" }
    } as unknown as EvidenceResult;

    const html = renderResults(
      dateResult,
      false,
      false,
      data,
      null,
      new Set(),
      1,
      0,
      null,
      { awarded: null, average: null, engineer: null },
      false,
      null,
      null,
      "",
      historyResult,
      null
    );

    expect(html).toContain("Let date: Jan 1, 2024-Jun 30, 2024");
  });
});
