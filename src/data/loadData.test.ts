import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppManifest, StateConfig } from "./schema";
import { loadStateAgencyItems, loadStateData, mapItemPriceSummary, mapItemTaxonomyMembership } from "./loadData";

afterEach(() => {
  vi.unstubAllGlobals();
});

function bidderFixture(partitioned = true) {
  const files = {
    sources: "sources.csv", lettings: "lettings.csv", contracts: "contracts.csv",
    contractProjects: "projects.csv", contractItems: "items.csv", bids: "bids.csv",
    bidItemPrices: "prices.csv", agencyItems: "agency.csv", agencyItemVersions: "versions.csv",
    itemTaxonomy: "taxonomy.csv", itemMappings: "mappings.csv", observations: "observations.csv",
    ...(partitioned ? { bidItemPricesByContract: "prices/index.json" } : {})
  };
  const state = {
    code: "IA", name: "Iowa", defaultAgencyId: "iowa", defaultAgencyName: "Iowa DOT",
    divisionLabel: "Division", sectionLabel: "Section", sectionPrefixLength: 2,
    capabilities: { districtFilter: false, engineerEstimate: false, bidderDetail: true, periodPriceHistory: false },
    sourceTypeLabels: {}, files
  } satisfies StateConfig;
  const manifest = { schemaVersion: 2, productTitle: "Test", common: { inflationIndexes: "inflation.csv" }, states: [state] } satisfies AppManifest;
  const priceHeader = "bid_item_price_id,contract_item_id,bid_id,contract_id,source_id,unit_price,extended_price,source_page,source_locator";
  const priceA = "price-a,item-a,bid-a,a,source,12.50,25,1,source.pdf#page=1";
  const priceB = "price-b,item-b,bid-b,b,source,20,40,2,source.pdf#page=2";
  const bodies: Record<string, string> = {
    "contracts.csv": "contract_id,state,official_contract_id\na,IA,A\nb,IA,B\nc,IA,C",
    "items.csv": "contract_item_id,contract_id,source_id,source_item_code,agency_item_id,description_raw,quantity,unit_raw,unit_normalized\nitem-a,a,source,0012,,Test item,2,EA,EACH\nitem-b,b,source,0012,,Test item,2,EA,EACH",
    "bids.csv": "bid_id,contract_id,bid_total,is_apparent_low,is_awarded\nbid-a,a,25,true,true\nbid-b,b,40,true,true",
    "prices.csv": [priceHeader, priceA, priceB].join("\n"),
    "prices/a.csv": [priceHeader, priceA].join("\n"),
    "prices/b.csv": [priceHeader, priceB].join("\n"),
    "prices/index.json": JSON.stringify({ schemaVersion: 1, contracts: { a: "prices/a.csv", b: "prices/b.csv" } })
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).split("data/")[1];
    return new Response(bodies[path] ?? "placeholder\n");
  });
  vi.stubGlobal("fetch", fetchMock);
  return { manifest, bodies, fetchMock, priceHeader, priceA, priceB };
}

describe("contract bidder-price loading", () => {
  it("opens source-only contracts without requesting a bidder index", async () => {
    const { manifest, fetchMock } = bidderFixture();
    const data = await loadStateData(manifest, "IA");
    fetchMock.mockClear();
    await data.ensureBidItemPricesLoaded("c");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads only the requested contract, shares concurrent requests, and preserves lookup aliases", async () => {
    const { manifest, fetchMock } = bidderFixture();
    const data = await loadStateData(manifest, "IA");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("prices"))).toBe(false);
    await Promise.all([data.ensureBidItemPricesLoaded("a"), data.ensureBidItemPricesLoaded("a")]);
    await data.ensureBidItemPricesLoaded("a");
    expect(data.bidItemPrices.map((price) => price.contractId)).toEqual(["a"]);
    expect(data.bidItemPrices[0]).toMatchObject({ agencyItemCode: "0012", descriptionRaw: "Test item", quantity: 2, unitPrice: 12.5 });
    expect(data.bidderItemObservations).toBe(data.bidItemPrices);
    expect(data.bidderItemsByBidTabItemId.get("item-a")).toEqual(data.bidItemPrices);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("prices/a.csv"))).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("prices.csv"))).toBe(false);
    await data.ensureBidItemPricesLoaded("b");
    expect(data.bidItemPrices.map((price) => price.contractId)).toEqual(["a", "b"]);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("index.json"))).toHaveLength(1);
    await data.ensureBidItemPricesLoaded("c");
    expect(data.bidItemPrices).toHaveLength(2);
    await expect(data.ensureBidItemPricesLoaded("unknown")).rejects.toThrow("valid contract");
  });

  it("retries a failed index request without falling back to the state CSV", async () => {
    const { manifest, bodies, fetchMock } = bidderFixture();
    const data = await loadStateData(manifest, "IA");
    fetchMock.mockImplementationOnce(async () => new Response("unavailable", { status: 503 }));
    await expect(data.ensureBidItemPricesLoaded("a")).rejects.toThrow("index: 503");
    expect(data.bidItemPrices).toHaveLength(0);
    await data.ensureBidItemPricesLoaded("a");
    expect(data.bidItemPrices).toHaveLength(1);
    expect(bodies["prices.csv"]).toBeDefined();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("data/prices.csv"))).toBe(false);
  });

  it("rejects a complete crossing partition without partial mutations and allows retry", async () => {
    const { manifest, bodies, priceHeader, priceA, priceB } = bidderFixture();
    const data = await loadStateData(manifest, "IA");
    bodies["prices/a.csv"] = [priceHeader, priceA, priceB].join("\n");
    await expect(data.ensureBidItemPricesLoaded("a")).rejects.toThrow("outside contract a");
    expect(data.bidItemPrices).toHaveLength(0);
    expect(data.bidItemPricesByContractItemId.size).toBe(0);
    bodies["prices/a.csv"] = [priceHeader, priceA].join("\n");
    await data.ensureBidItemPricesLoaded("a");
    expect(data.bidItemPrices).toHaveLength(1);
  });

  it("rejects malformed indexes and retries shard HTTP failures", async () => {
    const { manifest, bodies, fetchMock } = bidderFixture();
    const validIndex = bodies["prices/index.json"];
    bodies["prices/index.json"] = JSON.stringify({ schemaVersion: 1, contracts: [] });
    const data = await loadStateData(manifest, "IA");
    await expect(data.ensureBidItemPricesLoaded("a")).rejects.toThrow("index is invalid");
    bodies["prices/index.json"] = validIndex;
    const initialFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input) => String(input).endsWith("prices/a.csv")
      ? new Response("missing", { status: 404 }) : initialFetch(input));
    await expect(data.ensureBidItemPricesLoaded("a")).rejects.toThrow("404");
    fetchMock.mockImplementation(initialFetch);
    await data.ensureBidItemPricesLoaded("a");
    expect(data.bidItemPrices).toHaveLength(1);
  });

  it.each(["item-b,bid-a", "item-a,bid-b"])("rejects crossing item or bid relationships: %s", async (relationships) => {
    const { manifest, bodies, priceHeader } = bidderFixture();
    const data = await loadStateData(manifest, "IA");
    bodies["prices/a.csv"] = [priceHeader, `price-a,${relationships},a,source,1,2,1,page`].join("\n");
    await expect(data.ensureBidItemPricesLoaded("a")).rejects.toThrow("outside contract a");
    expect(data.bidItemPricesByEvidenceKey.size).toBe(0);
  });

  it("keeps legacy manifests compatible through a single aggregate load", async () => {
    const { manifest, fetchMock } = bidderFixture(false);
    const data = await loadStateData(manifest, "IA");
    await Promise.all([data.ensureBidItemPricesLoaded("a"), data.ensureBidItemPricesLoaded("b")]);
    expect(data.bidItemPrices).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("data/prices.csv"))).toHaveLength(1);
  });
});

describe("optional period-data CSV mappings", () => {
  it("maps signed annual prices and normalizes the state and unit fields", () => {
    const summary = mapItemPriceSummary({
      summary_id: "ne-summary-1",
      source_id: "ne-source-1",
      state: "ne",
      agency_id: "ne_ndot",
      agency_item_id: "ne_ndot_0005.11",
      agency_item_code: "0005.11",
      period_start_date: "2025-07-01",
      period_end_date: "2026-06-30",
      period_label: "July 2025 - June 2026",
      report_series: "july_june",
      description_raw: "TRAFFIC CONTROL MANAGEMENT DEFICIENCY",
      total_quantity: "55",
      unit_raw: "DAY",
      unit_normalized: "DAY",
      published_average_unit_price: "-500.00",
      total_bid: "-27500.00",
      source_page: "2",
      source_locator: "report.pdf#page=2;item=0005.11",
      derivation_method: "ndot_published_period_aggregate"
    });

    expect(summary.state).toBe("NE");
    expect(summary.publishedAverageUnitPrice).toBe(-500);
    expect(summary.totalBid).toBe(-27500);
    expect(summary.sourcePage).toBe(2);
  });

  it("maps taxonomy membership status without applying prefix inference", () => {
    const membership = mapItemTaxonomyMembership({
      membership_id: "ne-membership-1",
      state: "ne",
      agency_id: "ne_ndot",
      agency_item_id: "ne_ndot_1010.00",
      taxonomy_id: "ne-section-205",
      source_id: "ne-specifications-2017",
      match_status: "catalog_exact",
      notes: "Catalog specification reference 205.00"
    });

    expect(membership).toEqual({
      membershipId: "ne-membership-1",
      state: "NE",
      agencyId: "ne_ndot",
      agencyItemId: "ne_ndot_1010.00",
      taxonomyId: "ne-section-205",
      sourceId: "ne-specifications-2017",
      matchStatus: "catalog_exact",
      notes: "Catalog specification reference 205.00"
    });
  });
});

describe("state agency item loading", () => {
  it("loads and enriches only the selected state's catalog", async () => {
    const iowaState = {
      code: "IA",
      name: "Iowa",
      defaultAgencyId: "ia_iowa",
      defaultAgencyName: "Iowa DOT",
      divisionLabel: "Division",
      sectionLabel: "Section",
      sectionPrefixLength: 2,
      capabilities: { districtFilter: false, engineerEstimate: true, bidderDetail: true, periodPriceHistory: false },
      sourceTypeLabels: {},
      files: {
        sources: "states/ia/sources.csv",
        lettings: "states/ia/lettings.csv",
        contracts: "states/ia/contracts.csv",
        contractProjects: "states/ia/contract_projects.csv",
        contractItems: "states/ia/contract_items.csv",
        bids: "states/ia/bids.csv",
        agencyItems: "states/ia/agency_items.csv",
        agencyItemVersions: "states/ia/agency_item_versions.csv",
        itemTaxonomy: "states/ia/item_taxonomy.csv",
        itemMappings: "states/ia/item_mappings.csv",
        observations: "states/ia/item_observations.csv"
      }
    } satisfies StateConfig;
    const manifest = {
      schemaVersion: 2,
      productTitle: "Roadway Cost Estimator",
      common: { inflationIndexes: "common/inflation.csv" },
      states: [iowaState]
    } satisfies AppManifest;
    const itemCsv = [
      "agency_item_id,state,agency_id,agency_name,item_code,current_version_id,item_status,canonical_item_id",
      "ia:0012,ia,ia_iowa,Iowa DOT,0012,v1,current,"
    ].join("\n");
    const versionCsv = [
      "agency_item_version_id,agency_item_id,effective_from,effective_to,official_description,official_abbreviated_description,official_unit,spec_reference_code,source_id,is_current",
      "v1,ia:0012,,,Mobilization and setup,,EA,,ia-source,true"
    ].join("\n");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("agency_items.csv") ? itemCsv : url.endsWith("agency_item_versions.csv") ? versionCsv : "";
      return new Response(body, { status: body ? 200 : 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const items = await loadStateAgencyItems(manifest, "ia");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      state: "IA",
      agencyId: "ia_iowa",
      itemCode: "0012",
      officialDescription: "Mobilization and setup",
      officialUnit: "EACH"
    });
  });
});
