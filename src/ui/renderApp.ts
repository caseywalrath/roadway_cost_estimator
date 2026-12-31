import type { AppData, EvidenceRow, EvidenceStats, EvidenceSummaryStats, SearchQuery } from "../data/schema";
import { loadStateAgencyItems } from "../data/loadData";
import type { EvidenceSortKey } from "../data/schema";
import {
  buildEvidenceResult,
  buildEvidenceSummaryStats,
  buildEvidenceStats,
  createDefaultEvidenceFilters,
  createDefaultEvidenceSort,
  normalizeEvidenceDate
} from "../matching/buildEvidenceResult";
import {
  buildItemPriceHistoryResult,
  createDefaultItemPriceHistoryFilters,
  createDefaultItemPriceHistorySort
} from "../matching/buildItemPriceHistoryResult";
import type { ItemPriceHistorySortKey } from "../matching/buildItemPriceHistoryResult";
import { buildAnnualInflationAdjustedPriceSet, buildInflationAdjustedPriceSet, buildInflationAdjustedSummary } from "../matching/inflationAdjustment";
import type { InflationAdjustedSummary } from "../matching/inflationAdjustment";
import type {
  ProjectCostCategory,
  ProjectEvidenceContext,
  ProjectLineItem,
  ProjectSort,
  ProjectSortKey,
  ProjectWorkspaceState,
  UserProject
} from "../projects/projectWorkspace";
import {
  addProject,
  addProjectLineItem,
  calculateProject,
  createDefaultProjectSort,
  createId,
  createUserProject,
  createCatalogProjectLineItem,
  createCustomProjectLineItem,
  duplicateUserProject,
  enableProjectLineDescriptionOverride,
  findExactProjectCatalogItem,
  findDuplicateCatalogLineItemIds,
  getActiveProject,
  linkProjectLineItemToCatalog,
  projectConstructionCost,
  projectContingencyCost,
  projectGroupSuggestions,
  projectOtherCost,
  projectTotal,
  removeProjectLineItem,
  removeProjectFromState,
  replaceProject,
  replaceProjectLineItem,
  setActiveProject,
  setProjectLinePricingMode,
  updateProjectLineItem
} from "../projects/projectWorkspace";
import { downloadProjectBackup } from "../projects/projectBackup";
import { openProjectRepository, ProjectConflictError, type ProjectRepository } from "../projects/projectRepository";
import { ProjectEditCoordinator } from "../projects/projectEditCoordinator";
import { ExcelImportController, ExcelImportNeedsReviewError, type ExcelImportReadyDraft } from "./excelImportController";
import { downloadExcelImportReport } from "./excelImportReport";
import { downloadEvidenceCsv } from "./exportEvidenceCsv";
import { downloadItemPriceHistoryCsv } from "./exportItemPriceHistoryCsv";
import { downloadProjectCsv } from "./exportProjectCsv";
import {
  bindItemPicker,
  readQueryFromForm,
  renderExplorer
} from "./renderExplorer";
import {
  renderAddToProjectPanel,
  renderProjectManager,
  renderProjectWorkspace,
  renderProjectFixedItemSelector,
  formatProjectLineTotal
} from "./renderProjectWorkspace";
import type { PendingDuplicateProjectLine, ProjectManagerFilters, ProjectMetadataEditorView } from "./renderProjectWorkspace";
import { readEvidenceFiltersFromForm, renderResults } from "./renderResults";
import { getEvidencePage } from "./evidencePagination";
import { readItemPriceHistoryFiltersFromForm } from "./renderItemPriceHistory";
import { renderSourceReview } from "./renderSourceReview";
import { mountPageStickyTableHeaders } from "./pageStickyTableHeaders";
import { requestActionConfirmation } from "./actionConfirmation";
import {
  captureResultsTableScroll,
  restoreResultsTableScroll
} from "./resultsScroll";
import type { ResultsTableScrollPosition } from "./resultsScroll";
import { renderExcelImportWizard } from "./renderExcelImport";
import { ProjectBackupImportController } from "./projectBackupImportController";
import { renderProjectBackupImportWizard } from "./renderProjectBackupImport";
import { createPlanningController, type PlanningController } from "./planning/planningController";
import { loadPlanningLibrary } from "../planning/library";
import { openPlanningStore } from "../planning/storage";
import { planningAlternativeToProject, type CatalogEntry } from "../planning/toProject";

type AppView = "explorer" | "project" | "planning" | "sourceReview";

const PLANNING_STATES = new Set(["CO"]);
const appRenderSessions = new WeakMap<HTMLElement, symbol>();
type ProjectSubview = "workspace" | "manager";
type SaveStatus = "idle" | "saving" | "saved" | "failed";
type PendingFocus =
  | "sourceLauncher"
  | "sourceList"
  | "sourceDetail"
  | { sourceProjectId: string }
  | { projectLineId: string; field: string };

interface PendingEvidenceFilterFocus {
  name: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  districtMenuOpen: boolean;
}

export function createFreshCatalogExplorerQuery(emptyQuery: SearchQuery, lineItem: ProjectLineItem): SearchQuery {
  return {
    ...emptyQuery,
    state: lineItem.state,
    agencyId: lineItem.agencyId,
    agencyItemId: lineItem.agencyItemId,
    itemCode: lineItem.itemCode,
    description: lineItem.description,
    unit: lineItem.unit,
    quantity: null
  };
}

interface ProjectMetadataDraft extends ProjectMetadataEditorView {
  expectedRevision: number | null;
  initialState: string;
  initialName: string;
  initialLocation: string;
  initialNotes: string;
}

export async function renderApp(
  root: HTMLElement,
  data: AppData,
  onStateChange: (stateCode: string, initialView?: "explorer" | "project") => void,
  initialView: "explorer" | "project" = "explorer"
): Promise<void> {
  const appRenderSession = Symbol();
  appRenderSessions.set(root, appRenderSession);
  const emptyQuery: SearchQuery = {
    state: data.stateConfig.code,
    agencyId: data.stateConfig.defaultAgencyId,
    agencyItemId: "",
    countyRegion: "",
    workType: "Roadway",
    estimateYear: new Date().getFullYear(),
    sourceScope: "both",
    priceTypeScope: "awarded",
    itemCode: "",
    description: "",
    unit: "",
    quantity: null
  };
  const initializedRepository = await openProjectRepository();
  const projectRepository: ProjectRepository = initializedRepository.repository;
  let projectState: ProjectWorkspaceState = initializedRepository.state;
  let projectStorageWarning = initializedRepository.warning;
  let query = { ...emptyQuery };
  let evidenceFilters = createDefaultEvidenceFilters(query);
  let evidenceSort = createDefaultEvidenceSort();
  let evidencePage = 0;
  let evidencePageContext = "";
  let detailLoadError: string | null = null;
  let detailLoadRequest = 0;
  let itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
  let itemPriceHistorySort = createDefaultItemPriceHistorySort();
  let projectSort = createDefaultProjectSort();
  let evidenceFiltersExpanded = true;
  let itemSearchCollapsed = false;
  let excludedSummaryRowIds = new Set<string>();
  let inflationAdjustmentEnabled = false;
  let selectedBidderDetailKey: string | null = null;
  let selectedSourceProjectId: string | null = null;
  let activeView: AppView = initialView;
  let planningController: PlanningController | null = null;
  let projectSubview: ProjectSubview = "workspace";
  let projectManagerFilters: ProjectManagerFilters = { query: "", state: "all", status: "active" };
  let projectReadOnly = false;
  let saveStatus: SaveStatus = "idle";
  let lastSavedAt: string | null = getActiveProject(projectState, data.stateConfig.code)?.updatedAt ?? null;
  let saveTimer: number | null = null;
  let saveQueue: Promise<void> = Promise.resolve();
  let localChangeVersion = 0;
  let persistedChangeVersion = 0;
  let lastSnapshotRevision = 0;
  let snapshotTimer: number | null = null;
  let storagePersistenceRequested = false;
  let pendingFocus: PendingFocus | null = null;
  let pendingEvidenceFilterFocus: PendingEvidenceFilterFocus | null = null;
  let pendingResultsTableScroll: ResultsTableScrollPosition | null = null;
  let evidenceFilterDebounceTimer: number | null = null;
  let pendingDuplicateLine: PendingDuplicateProjectLine | null = null;
  let projectOrigin: { projectId: string; lineItemId: string; agencyItemId: string } | null = null;
  const sortedAgencyItems = [...data.agencyItems]
    .sort((left, right) => left.itemCode.localeCompare(right.itemCode, undefined, { numeric: true, sensitivity: "base" }) || left.agencyItemId.localeCompare(right.agencyItemId));
  let projectLineNotice: string | null = null;
  let projectLineNoticeToken = 0;
  const dismissedCatalogMatchByLineId = new Map<string, string>();
  let projectMetadataDraft: ProjectMetadataDraft | null = null;
  let excelImportController: ExcelImportController | null = null;
  let backupImportController: ProjectBackupImportController | null = null;
  let excelImportReadyDraft: ExcelImportReadyDraft | null = null;
  let excelImportProjectToOpenAfterCommit: { projectId: string; state: string } | null = null;
  const editCoordinator = new ProjectEditCoordinator();
  editCoordinator.setLostOwnershipHandler(() => {
    projectReadOnly = true;
    render();
  });
  editCoordinator.setOwnershipAvailableHandler(() => {
    const project = getActiveProject(projectState, data.stateConfig.code);
    if (!project) return;
    editCoordinator.takeOver(project.projectId);
    projectReadOnly = false;
    projectStorageWarning = null;
    render();
  });
  const initialProject = getActiveProject(projectState, data.stateConfig.code);
  if (initialProject) lastSnapshotRevision = initialProject.revision;
  if (initialProject) projectReadOnly = !(await editCoordinator.claim(initialProject.projectId));

  function render(): void {
    const result = buildEvidenceResult(data, query, evidenceFilters, evidenceSort);
    const nextPageContext = JSON.stringify([result.query.agencyItemId, result.query.itemCode, result.filters, result.sort]);
    if (nextPageContext !== evidencePageContext) {
      evidencePage = 0;
      evidencePageContext = nextPageContext;
      detailLoadError = null;
    }
    evidencePage = getEvidencePage(result.filteredRows.length, evidencePage).page;
    const itemPriceHistoryResult = buildItemPriceHistoryResult(data, result.query, itemPriceHistoryFilters, itemPriceHistorySort);
    const annualInflationAdjustedPriceSet = inflationAdjustmentEnabled
      ? buildAnnualInflationAdjustedPriceSet(itemPriceHistoryResult.filteredRows, data.inflationIndexByPeriod)
      : null;
    const includedRows = includedEvidenceRows(result.filteredRows, excludedSummaryRowIds);
    const includedStats = buildEvidenceStats(includedRows);
    const includedSummaryStats = buildEvidenceSummaryStats(includedRows);
    const inflationAdjustedSummary = inflationAdjustmentEnabled
      ? buildInflationAdjustedSummary(includedRows, data.inflationIndexByPeriod)
      : null;
    const inflationAdjustedPriceSet = inflationAdjustmentEnabled
      ? buildInflationAdjustedPriceSet(result.filteredRows, data.inflationIndexByPeriod)
      : null;
    const visibleExcludedCount = result.filteredRows.length - includedRows.length;
    const activeProject = getActiveProject(projectState, data.stateConfig.code);
    if (projectOrigin && projectOrigin.projectId !== activeProject?.projectId) projectOrigin = null;
    const sourceLine = activeProject && projectOrigin?.projectId === activeProject.projectId
      ? activeProject.lineItems.find((line) => line.lineItemId === projectOrigin?.lineItemId && line.agencyItemId === result.query.agencyItemId) ?? null
      : null;
    const orderedAgencyItems = sortedAgencyItems.filter((item) => item.agencyId === result.query.agencyId);
    const selectedItemIndex = orderedAgencyItems.findIndex((item) => item.agencyItemId === result.query.agencyItemId);
    const adjacentItem = (index: number) => {
      const item = orderedAgencyItems[index];
      return item ? { id: item.agencyItemId, code: item.itemCode, description: item.officialDescription } : null;
    };
    const adjacentItems = selectedItemIndex < 0 ? null : {
      previous: adjacentItem(selectedItemIndex - 1),
      next: adjacentItem(selectedItemIndex + 1)
    };
    const addToProjectPanelHtml = renderAddToProjectPanel(
      result,
      activeProject,
      pendingDuplicateLine,
      projectLineNotice,
      sourceLine
    );

    root.innerHTML = `
      <main class="app-shell">
        <header class="app-header">
          <div class="app-brand">
            <img class="app-logo" src="brand/FHU-logo.png" alt="FHU — Felsburg Holt & Ullevig" />
            <span class="app-brand__divider" aria-hidden="true"></span>
            <h1>${escapeHtml(data.manifest.productTitle)}</h1>
          </div>
          <div class="app-header-controls">
            <label class="state-switcher">
              <select id="state-selector" aria-label="Select state">
                ${data.manifest.states.map((state) => `
                  <option value="${state.code}" ${state.code === data.stateConfig.code ? "selected" : ""}>${escapeHtml(state.name)}</option>
                `).join("")}
              </select>
            </label>
            <nav class="app-view-tabs" aria-label="Primary views">
              ${renderViewTab("explorer", "Explorer", activeView)}
              ${renderViewTab("project", "Project", activeView)}
              ${PLANNING_STATES.has(data.stateConfig.code) ? renderViewTab("planning", "Planning", activeView) : ""}
            </nav>
          </div>
        </header>

        ${projectStorageWarning ? `<p class="storage-warning">${escapeHtml(projectStorageWarning)}</p>` : ""}
        ${detailLoadError ? `<p class="storage-warning" role="alert">${escapeHtml(detailLoadError)}</p>` : ""}

        ${activeView === "explorer" ? `
            <section class="workspace-grid ${itemSearchCollapsed ? "workspace-grid--item-search-collapsed" : ""}">
              ${itemSearchCollapsed ? "" : renderExplorer(query, data.agencyItems, data.specSections, data.stateConfig, data.itemTaxonomyMembershipsByAgencyItemId)}
              ${renderResults(
                result,
                evidenceFiltersExpanded,
                itemSearchCollapsed,
                data,
                selectedBidderDetailKey,
                excludedSummaryRowIds,
                includedRows.length,
                visibleExcludedCount,
                includedStats,
                includedSummaryStats,
                inflationAdjustmentEnabled,
                inflationAdjustedSummary,
                inflationAdjustedPriceSet,
                addToProjectPanelHtml,
                itemPriceHistoryResult,
                annualInflationAdjustedPriceSet,
                adjacentItems,
                evidencePage
              )}
            </section>
          ` : activeView === "planning"
            ? `<section class="planning-host" data-planning-mount></section>`
            : activeView === "project"
            ? backupImportController
              ? renderProjectBackupImportWizard(backupImportController.viewModel)
              : excelImportController
              ? renderExcelImportWizard(excelImportController.viewModel, data.manifest.states, activeProject ? (activeProject.name.trim() || "Untitled Project") : null)
              : projectSubview === "manager"
                ? renderProjectManager(projectState.projects, data.manifest.states, data.stateConfig.code, projectManagerFilters, activeProject, projectReadOnly, projectMetadataDraft)
                : renderProjectWorkspace(activeProject, projectState.projects, data.manifest.states, data.stateConfig.code, projectReadOnly, projectMetadataDraft, projectSort)
            : renderSourceReview(data, selectedSourceProjectId)}

        <footer class="app-footer">
          <span class="app-footer__firm">Felsburg Holt &amp; Ullevig</span>
          <span class="app-footer__dot" aria-hidden="true">•</span>
          <span>${escapeHtml(data.manifest.productTitle)}</span>
          <span class="app-footer__dot" aria-hidden="true">•</span>
          <span>&copy; ${new Date().getFullYear()}</span>
          <a class="app-footer__monitor-link" href="http://127.0.0.1:4180/" target="_blank" rel="noopener" title="Open the locally running Data Source Monitor">Data Source Monitor</a>
          <span class="app-footer__save-status" data-project-save-status role="status" aria-live="polite">${escapeHtml(saveStatusText(saveStatus, lastSavedAt))}</span>
        </footer>
      </main>
    `;

    applyPendingFocus(root, pendingFocus);
    pendingFocus = null;
    restoreEvidenceFilterFocus(root, pendingEvidenceFilterFocus);
    pendingEvidenceFilterFocus = null;
    restoreResultsTableScroll(root, pendingResultsTableScroll);
    pendingResultsTableScroll = null;
    mountPageStickyTableHeaders(root);

    const planningMount = root.querySelector<HTMLElement>("[data-planning-mount]");
    if (planningMount) {
      planningController ??= createPlanningController({
        loadLibrary: () => loadPlanningLibrary(),
        openStore: () => openPlanningStore(),
        now: () => new Date().toISOString(),
        newId: () => crypto.randomUUID(),
        createEngineerProject: async (library, planning, alternativeId) => {
          const created = planningAlternativeToProject(library, planning, alternativeId, {
            now: new Date().toISOString(),
            newId: (prefix) => createId(prefix),
            catalog: planningCatalogEntry
          });
          if (!(await openNewProject(created.project))) {
            throw new Error("the open engineer Project has unsaved changes that could not be saved. Open the Project tab, resolve them, and try again.");
          }
        }
      });
      planningController.mount(planningMount);
    } else {
      planningController?.unmount();
    }

    root.querySelectorAll<HTMLButtonElement>("[data-app-view]").forEach((button) => {
      button.addEventListener("click", async () => {
        const nextView = button.dataset.appView;

        if (nextView !== "explorer" && nextView !== "project" && nextView !== "planning") {
          return;
        }
        if (activeView === "planning" && nextView !== "planning") void planningController?.flush();
        if (excelImportController?.viewModel.commitStatus === "committing" || backupImportController?.isCommitting) return;
        if (!(await confirmDiscardProjectMetadataDraft(button))) return;

        if (excelImportController && nextView !== "project") {
          excelImportController.cancel();
          return;
        }
        if (backupImportController && nextView !== "project") {
          backupImportController.cancel();
          return;
        }

        activeView = nextView;
        if (nextView === "project") projectSubview = "workspace";
        selectedBidderDetailKey = null;
        selectedSourceProjectId = null;
        render();
      });
    });

    root.querySelector<HTMLSelectElement>("#state-selector")?.addEventListener("change", (event) => {
      const nextStateCode = (event.currentTarget as HTMLSelectElement).value;
      void (async () => {
        if (excelImportController?.viewModel.commitStatus === "committing" || backupImportController?.isCommitting) {
          render();
          return;
        }
        if (!(await confirmDiscardProjectMetadataDraft(event.currentTarget as HTMLElement))) {
          render();
          return;
        }
        if (!(await flushPendingProjectSave())) {
          render();
          return;
        }
        await planningController?.flush();
        // Release the Planning store and listeners; a new controller is created if Planning is opened again.
        planningController?.dispose();
        planningController = null;
        cleanupProjectSession();
        onStateChange(nextStateCode, "explorer");
      })();
    });

    const form = root.querySelector<HTMLFormElement>("#explorer-form");
    if (form) {
      bindItemPicker(form, data.agencyItems, data.specSections, data.stateConfig, data.itemTaxonomyMembershipsByAgencyItemId);
    }

    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      cancelEvidenceFilterUpdate();
      const nextQuery = readQueryFromForm(form, query);
      if (nextQuery.agencyItemId !== query.agencyItemId) projectOrigin = null;
      query = nextQuery;
      evidencePage = 0;
      evidenceFilters = createDefaultEvidenceFilters(query);
      evidenceSort = createDefaultEvidenceSort();
      itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
      itemPriceHistorySort = createDefaultItemPriceHistorySort();
      excludedSummaryRowIds = new Set<string>();
      selectedBidderDetailKey = null;
      selectedSourceProjectId = null;
      evidenceFiltersExpanded = true;
      itemSearchCollapsed = Boolean(query.itemCode);
      render();
    });

    root.querySelectorAll<HTMLButtonElement>("[data-adjacent-item-id]").forEach((button) => {
      button.addEventListener("click", () => {
        const item = orderedAgencyItems.find((candidate) => candidate.agencyItemId === button.dataset.adjacentItemId);
        if (!item) return;
        cancelEvidenceFilterUpdate();
        projectOrigin = null;
        pendingDuplicateLine = null;
        query = {
          ...emptyQuery,
          agencyId: item.agencyId,
          agencyItemId: item.agencyItemId,
          itemCode: item.itemCode,
          description: item.officialDescription,
          unit: item.officialUnit
        };
        evidenceFilters = createDefaultEvidenceFilters(query);
        evidenceSort = createDefaultEvidenceSort();
        itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
        itemPriceHistorySort = createDefaultItemPriceHistorySort();
        excludedSummaryRowIds = new Set<string>();
        selectedBidderDetailKey = null;
        selectedSourceProjectId = null;
        evidenceFiltersExpanded = true;
        itemSearchCollapsed = true;
        render();
        root.querySelector<HTMLElement>(".adjacent-item-controls")?.focus();
      });
    });

    root.querySelector<HTMLButtonElement>("#toggle-evidence-filters")?.addEventListener("click", () => {
      evidenceFiltersExpanded = !evidenceFiltersExpanded;
      render();
    });

    const evidenceFiltersForm = root.querySelector<HTMLFormElement>("#evidence-filters-form");
    evidenceFiltersForm?.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select").forEach((control) => {
      if (control.name === "districts") {
        control.addEventListener("change", () => scheduleEvidenceFilterUpdate(evidenceFiltersForm, 250));
        return;
      }

      if (control instanceof HTMLInputElement) {
        const manuallyTypedRange = ["quantityMin", "quantityMax", "priceMin", "priceMax"].includes(control.name);
        control.addEventListener("input", () => scheduleEvidenceFilterUpdate(evidenceFiltersForm, manuallyTypedRange ? 700 : 300));
        control.addEventListener("blur", () => applyEvidenceFiltersFromForm(evidenceFiltersForm, false));
      } else {
        control.addEventListener("change", () => applyEvidenceFiltersFromForm(evidenceFiltersForm));
      }
    });

    evidenceFiltersForm?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      applyEvidenceFiltersFromForm(evidenceFiltersForm);
    });

    root.querySelector<HTMLButtonElement>("#clear-evidence-filters")?.addEventListener("click", () => {
      if (evidenceFilterDebounceTimer !== null) {
        window.clearTimeout(evidenceFilterDebounceTimer);
        evidenceFilterDebounceTimer = null;
      }
      evidenceFilters = createDefaultEvidenceFilters(result.query);
      selectedBidderDetailKey = null;
      selectedSourceProjectId = null;
      evidenceFiltersExpanded = true;
      render();
    });

    const itemPriceHistoryFiltersForm = root.querySelector<HTMLFormElement>("#item-price-history-filters-form");
    itemPriceHistoryFiltersForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      itemPriceHistoryFilters = readItemPriceHistoryFiltersFromForm(itemPriceHistoryFiltersForm);
      render();
    });
    root.querySelector<HTMLButtonElement>("#clear-item-price-history-filters")?.addEventListener("click", () => {
      itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
      render();
    });
    root.querySelectorAll<HTMLButtonElement>("[data-item-price-history-sort-key]").forEach((button) => {
      button.addEventListener("click", () => {
        const key = button.dataset.itemPriceHistorySortKey as ItemPriceHistorySortKey | undefined;
        if (!key) return;
        itemPriceHistorySort = itemPriceHistorySort.key === key
          ? { key, direction: itemPriceHistorySort.direction === "asc" ? "desc" : "asc" }
          : { key, direction: key === "period" || key === "quantity" || key === "averageUnitPrice" || key === "totalBid" ? "desc" : "asc" };
        render();
      });
    });
    root.querySelector<HTMLButtonElement>("#download-item-price-history-csv")?.addEventListener("click", () => {
      downloadItemPriceHistoryCsv(itemPriceHistoryResult);
    });

    root.querySelector<HTMLButtonElement>("#clear-query")?.addEventListener("click", () => {
      cancelEvidenceFilterUpdate();
      projectOrigin = null;
      query = { ...emptyQuery };
      evidenceFilters = createDefaultEvidenceFilters(query);
      evidenceSort = createDefaultEvidenceSort();
      itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
      itemPriceHistorySort = createDefaultItemPriceHistorySort();
      excludedSummaryRowIds = new Set<string>();
      selectedBidderDetailKey = null;
      selectedSourceProjectId = null;
      evidenceFiltersExpanded = true;
      itemSearchCollapsed = false;
      render();
    });

    root.querySelector<HTMLButtonElement>("#edit-item-search")?.addEventListener("click", () => {
      itemSearchCollapsed = false;
      selectedBidderDetailKey = null;
      selectedSourceProjectId = null;
      render();
    });

    root.querySelector<HTMLButtonElement>("#download-matching-projects-csv")?.addEventListener("click", () => {
      downloadEvidenceCsv(result, includedRows, data);
    });

    root.querySelector<HTMLInputElement>("#inflation-adjustment-toggle")?.addEventListener("change", (event) => {
      pendingResultsTableScroll = captureResultsTableScroll(root);
      inflationAdjustmentEnabled = (event.currentTarget as HTMLInputElement).checked;
      render();
    });

    root.querySelectorAll<HTMLInputElement>("[data-exclude-row-id]").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const rowId = checkbox.dataset.excludeRowId;

        if (!rowId) {
          return;
        }

        if (checkbox.checked) {
          excludedSummaryRowIds.add(rowId);
        } else {
          excludedSummaryRowIds.delete(rowId);
        }

        render();
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-evidence-sort-key]").forEach((button) => {
      button.addEventListener("click", () => {
        const sortKey = button.dataset.evidenceSortKey as EvidenceSortKey | undefined;

        if (!sortKey) {
          return;
        }

        evidenceSort = evidenceSort.key === sortKey
          ? {
              key: sortKey,
              direction: evidenceSort.direction === "asc" ? "desc" : "asc"
            }
          : {
              key: sortKey,
              direction: defaultSortDirection(sortKey)
            };
        render();
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-evidence-page]").forEach((button) => {
      button.addEventListener("click", () => {
        const nextPage = Number(button.dataset.evidencePage);
        if (!Number.isInteger(nextPage) || button.disabled) return;
        if (evidenceFilterDebounceTimer !== null && evidenceFiltersForm) {
          applyEvidenceFiltersFromForm(evidenceFiltersForm);
          return;
        }
        cancelEvidenceFilterUpdate();
        evidencePage = getEvidencePage(result.filteredRows.length, nextPage).page;
        selectedBidderDetailKey = null;
        render();
        const pagination = root.querySelector<HTMLElement>("[data-evidence-pagination]");
        pagination?.focus({ preventScroll: true });
        pagination?.scrollIntoView({ block: "nearest" });
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-bidder-detail-key]").forEach((button) => {
      button.addEventListener("click", async () => {
        const detailKey = button.dataset.bidderDetailKey ?? "";
        const row = result.filteredRows.find((candidate) => candidate.bidderDetailKey === detailKey);
        const contractId = row?.project?.projectId;
        if (!contractId) return;
        await loadContractDetail(button, contractId, () => {
          selectedBidderDetailKey = detailKey;
          selectedSourceProjectId = null;
        });
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-source-project-id]").forEach((button) => {
      button.addEventListener("click", async () => {
        const contractId = button.dataset.sourceProjectId;
        if (!contractId) return;
        await loadContractDetail(button, contractId, () => {
          activeView = "sourceReview";
          selectedSourceProjectId = contractId;
          selectedBidderDetailKey = null;
          pendingFocus = "sourceDetail";
        });
      });
    });

    root.querySelector<HTMLAnchorElement>("[data-open-source-review]")?.addEventListener("click", (event) => {
      event.preventDefault();
      activeView = "sourceReview";
      selectedBidderDetailKey = null;
      selectedSourceProjectId = null;
      pendingFocus = "sourceList";
      render();
    });

    root.querySelectorAll<HTMLButtonElement>("[data-bid-tab-project-id]").forEach((button) => {
      button.addEventListener("click", async () => {
        const contractId = button.dataset.bidTabProjectId;
        if (!contractId) return;
        await loadContractDetail(button, contractId, () => {
          selectedSourceProjectId = contractId;
          selectedBidderDetailKey = null;
          pendingFocus = "sourceDetail";
        });
      });
    });

    root.querySelector<HTMLButtonElement>("[data-close-bidder-detail]")?.addEventListener("click", () => {
      selectedBidderDetailKey = null;
      render();
    });

    root.querySelector<HTMLButtonElement>("[data-back-to-source-list]")?.addEventListener("click", () => {
      const projectId = selectedSourceProjectId;
      selectedSourceProjectId = null;
      pendingFocus = projectId ? { sourceProjectId: projectId } : "sourceList";
      render();
    });

    root.querySelectorAll<HTMLButtonElement>("[data-close-source-review]").forEach((button) => {
      button.addEventListener("click", () => {
        activeView = "explorer";
        selectedSourceProjectId = null;
        pendingFocus = "sourceLauncher";
        render();
      });
    });

    bindAddToProjectForm(
      root,
      result,
      includedRows,
      includedStats,
      includedSummaryStats,
      inflationAdjustmentEnabled,
      inflationAdjustedSummary,
      sourceLine
    );
    bindDuplicateProjectActions(root);
    bindProjectMetadataEditor(root);
    bindProjectWorkspace(root);
    bindProjectManager(root);
    bindImportControls(root);
    excelImportController?.bind(root);
    backupImportController?.bind(root);
  }

  function persistProjectState(nextState: ProjectWorkspaceState, renderAfterSave: boolean): void {
    projectState = nextState;
    localChangeVersion += 1;
    setSaveStatus("saving");
    ensurePersistentStorageRequested();
    if (renderAfterSave) render();
    if (renderAfterSave) {
      void queueProjectSave();
      return;
    }
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      void queueProjectSave();
    }, 400);
  }

  function queueProjectSave(): Promise<void> {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    saveQueue = saveQueue.then(async () => {
      if (localChangeVersion <= persistedChangeVersion) return;
      const project = getActiveProject(projectState, data.stateConfig.code);
      if (!project || projectReadOnly) return;
      const capturedChangeVersion = localChangeVersion;
      const expectedRevision = project.revision;
      try {
        const saved = await projectRepository.saveProject(structuredClone(project), expectedRevision);
        const current = projectState.projects.find((candidate) => candidate.projectId === project.projectId);
        if (current?.revision === expectedRevision) {
          projectState = replaceProject(projectState, {
            ...current,
            revision: saved.revision,
            updatedAt: saved.updatedAt
          });
        }
        if (projectMetadataDraft?.projectId === saved.projectId) {
          projectMetadataDraft = { ...projectMetadataDraft, expectedRevision: saved.revision };
        }
        persistedChangeVersion = Math.max(persistedChangeVersion, capturedChangeVersion);
        lastSavedAt = saved.updatedAt;
        setSaveStatus(projectRepository.isPersistent ? "saved" : "failed");
        if (capturedChangeVersion !== localChangeVersion) void queueProjectSave();
      } catch (error) {
        projectStorageWarning = error instanceof ProjectConflictError
          ? error.message
          : "Project changes could not be saved to browser storage.";
        projectReadOnly = error instanceof ProjectConflictError;
        setSaveStatus("failed");
        render();
      }
    });
    return saveQueue;
  }

  async function flushPendingProjectSave(): Promise<boolean> {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    await queueProjectSave();
    return localChangeVersion <= persistedChangeVersion;
  }

  function setSaveStatus(status: SaveStatus): void {
    saveStatus = status;
    const statusElement = root.querySelector<HTMLElement>("[data-project-save-status]");
    if (statusElement) statusElement.textContent = saveStatusText(saveStatus, lastSavedAt);
  }

  function bindAddToProjectForm(
    rootElement: HTMLElement,
    result: ReturnType<typeof buildEvidenceResult>,
    includedRows: EvidenceRow[],
    includedStats: EvidenceStats | null,
    includedSummaryStats: EvidenceSummaryStats,
    inflationAdjustmentEnabled: boolean,
    inflationAdjustedSummary: InflationAdjustedSummary | null,
    sourceLine: ProjectLineItem | null
  ): void {
    const addForm = rootElement.querySelector<HTMLFormElement>("#add-project-item-form");

    if (!addForm) {
      return;
    }

    const costInput = addForm.elements.namedItem("preferredUnitCost") as HTMLInputElement | null;
    const groupInput = addForm.elements.namedItem("group") as HTMLInputElement | null;
    const quantityInput = addForm.elements.namedItem("quantity") as HTMLInputElement | null;
    const notesInput = addForm.elements.namedItem("notes") as HTMLTextAreaElement | null;
    const costSourceInput = addForm.elements.namedItem("costSource") as HTMLInputElement | null;
    const addDuplicateButton = addForm.querySelector<HTMLButtonElement>("[data-add-project-duplicate]");

    const updateDuplicateButtonVisibility = (): void => {
      if (!sourceLine || !addDuplicateButton) return;
      const quantity = readNullableProjectNumber(quantityInput);
      const preferredUnitCost = readNullableProjectCurrency(costInput);
      const changed = (groupInput?.value.trim() ?? "") !== sourceLine.group.trim()
        || !quantity.valid
        || quantity.value !== sourceLine.quantity
        || !preferredUnitCost.valid
        || preferredUnitCost.value !== sourceLine.preferredUnitCost
        || (notesInput?.value ?? "") !== sourceLine.notes;
      addDuplicateButton.hidden = !changed;
    };

    for (const input of [groupInput, costInput, quantityInput, notesInput]) {
      input?.addEventListener("input", updateDuplicateButtonVisibility);
      input?.addEventListener("change", updateDuplicateButtonVisibility);
    }
    costInput?.addEventListener("input", () => {
      if (costSourceInput) {
        costSourceInput.value = "manual";
      }
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-project-cost-value]").forEach((button) => {
      button.addEventListener("click", () => {
        const costValue = readOptionalFormNumber(button.dataset.projectCostValue ?? "");

        if (costValue === null || !costInput) {
          return;
        }

        costInput.value = formatDecimalInput(roundToHundredth(costValue));
        if (costSourceInput) {
          costSourceInput.value = "quick_fill";
        }
        updateDuplicateButtonVisibility();
      });
    });

    addForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const duplicateSubmission = (event.submitter as HTMLButtonElement | null)?.matches("[data-add-project-duplicate]") ?? false;

      const activeProject = getActiveProject(projectState, data.stateConfig.code);

      if (!activeProject) {
        activeView = "project";
        render();
        return;
      }
      if (projectReadOnly) {
        projectStorageWarning = "This Project is read-only because it is being edited in another browser tab.";
        render();
        return;
      }

      const preferredUnitCostInput = costInput;
      const originProject = projectOrigin?.projectId === activeProject.projectId ? activeProject : null;
      const originLine = originProject?.lineItems.find((line) => line.lineItemId === projectOrigin?.lineItemId && line.agencyItemId === result.query.agencyItemId) ?? null;
      if (projectOrigin && !originLine) {
        projectStorageWarning = "The source Project line changed or was removed. Reopen it from the Project table.";
        projectOrigin = null;
        render();
        return;
      }
      const quantity = originLine
        ? readNullableProjectNumber(quantityInput)
        : { value: readRequiredPositiveNumber(quantityInput, "Enter a quantity greater than zero."), valid: true };
      const preferredUnitCost = originLine
        ? readNullableProjectCurrency(preferredUnitCostInput)
        : { value: readRequiredPositiveCurrency(preferredUnitCostInput, "Enter a unit cost greater than zero."), valid: true };
      if (!quantity.valid || !preferredUnitCost.valid) {
        const invalidInput = !quantity.valid ? quantityInput : preferredUnitCostInput;
        invalidInput?.setCustomValidity("Enter a non-negative number or leave this field blank.");
        invalidInput?.reportValidity();
        return;
      }
      if (!result.query.itemCode || (!originLine && (quantity.value === null || preferredUnitCost.value === null))) return;

      const costSource = costSourceInput?.value === "quick_fill" ? "quick_fill" : "manual";
      const lineItem = createCatalogProjectLineItem({
        state: data.stateConfig.code,
        agencyId: result.query.agencyId,
        agencyItemId: result.query.agencyItemId,
        itemCode: result.query.itemCode,
        description: result.interpretedDescription,
        unit: result.query.unit,
        group: groupInput?.value ?? "",
        quantity: quantity.value,
        preferredUnitCost: preferredUnitCost.value,
        notes: notesInput?.value ?? "",
        evidenceContext: buildProjectEvidenceContext(
          result,
          includedRows,
          includedStats,
          includedSummaryStats,
          inflationAdjustmentEnabled,
          inflationAdjustedSummary,
          costSource
        )
      });
      if (originLine && !duplicateSubmission) {
        if (projectReadOnly || !editCoordinator.owns(activeProject.projectId) || activeProject.status !== "active") {
          projectStorageWarning = "This Project cannot be edited in this browser tab.";
          render();
          return;
        }
        const updated: ProjectLineItem = {
          ...originLine,
          group: lineItem.group,
          quantity: lineItem.quantity,
          preferredUnitCost: lineItem.preferredUnitCost,
          notes: lineItem.notes,
          evidenceContext: lineItem.evidenceContext
        };
        showProjectLineNotice(`${updated.itemCode} updated in Project.`);
        persistProjectState(replaceProjectLineItem(projectState, activeProject.projectId, originLine.lineItemId, updated), true);
        return;
      }
      if (originLine && duplicateSubmission && (!editCoordinator.owns(activeProject.projectId) || activeProject.status !== "active")) {
        projectStorageWarning = "This Project cannot be edited in this browser tab.";
        render();
        return;
      }
      if (originLine && duplicateSubmission) {
        pendingDuplicateLine = null;
        projectOrigin = { projectId: activeProject.projectId, lineItemId: lineItem.lineItemId, agencyItemId: lineItem.agencyItemId };
        showProjectLineNotice(`${lineItem.itemCode} duplicated in Project.`);
        persistProjectState(addProjectLineItem(projectState, activeProject.projectId, lineItem), true);
        return;
      }
      const matchingLineIds = findDuplicateCatalogLineItemIds(activeProject, lineItem.agencyItemId);

      if (matchingLineIds.length > 0) {
        pendingDuplicateLine = {
          lineItem,
          matchingLineIds
        };
        render();
        return;
      }

      pendingDuplicateLine = null;
      showProjectLineNotice(`${lineItem.itemCode} added to Project.`);
      persistProjectState(addProjectLineItem(projectState, activeProject.projectId, lineItem), true);
    });
  }

  function bindDuplicateProjectActions(rootElement: HTMLElement): void {
    rootElement.querySelectorAll<HTMLButtonElement>("[data-duplicate-project-action]").forEach((button) => {
      button.addEventListener("click", () => {
        const action = button.dataset.duplicateProjectAction;
        const activeProject = getActiveProject(projectState, data.stateConfig.code);

        if (!pendingDuplicateLine || !activeProject) {
          return;
        }

        if (action === "cancel") {
          pendingDuplicateLine = null;
          render();
          return;
        }

        if (action === "add") {
          const lineItem = pendingDuplicateLine.lineItem;
          pendingDuplicateLine = null;
          showProjectLineNotice(`${lineItem.itemCode} added to Project as a new line.`);
          persistProjectState(addProjectLineItem(projectState, activeProject.projectId, lineItem), true);
          return;
        }

        if (action === "update") {
          const form = rootElement.querySelector<HTMLFormElement>("#duplicate-project-item-form");
          const formData = form ? new FormData(form) : null;
          const selectedLineItemId = String(formData?.get("lineItemId") || "");

          if (!selectedLineItemId) {
            return;
          }

          const lineItem = pendingDuplicateLine.lineItem;
          pendingDuplicateLine = null;
          showProjectLineNotice(`${lineItem.itemCode} updated in Project.`);
          persistProjectState(
            replaceProjectLineItem(projectState, activeProject.projectId, selectedLineItemId, lineItem),
            true
          );
        }
      });
    });
  }

  async function loadContractDetail(button: HTMLButtonElement, contractId: string, onLoaded: () => void): Promise<void> {
    const request = ++detailLoadRequest;
    const detailContext = () => JSON.stringify([activeView, selectedSourceProjectId, itemSearchCollapsed, evidencePageContext, evidencePage]);
    const requestedContext = detailContext();
    const isCurrentRequest = () => request === detailLoadRequest
      && appRenderSessions.get(root) === appRenderSession
      && root.querySelector<HTMLSelectElement>("#state-selector")?.value === data.stateConfig.code
      && detailContext() === requestedContext;
    detailLoadError = null;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "Loading bidder prices…";
    try {
      await data.ensureBidItemPricesLoaded(contractId);
      if (!isCurrentRequest()) return;
      onLoaded();
      render();
    } catch (error) {
      if (!isCurrentRequest()) return;
      detailLoadError = `Could not load bidder prices. ${error instanceof Error ? error.message : String(error)} Try opening the detail again.`;
      render();
    }
  }

  function scheduleEvidenceFilterUpdate(form: HTMLFormElement, delay: number): void {
    if (evidenceFilterDebounceTimer !== null) {
      window.clearTimeout(evidenceFilterDebounceTimer);
    }
    evidenceFilterDebounceTimer = window.setTimeout(() => {
      evidenceFilterDebounceTimer = null;
      applyEvidenceFiltersFromForm(form);
    }, delay);
  }

  function cancelEvidenceFilterUpdate(): void {
    if (evidenceFilterDebounceTimer !== null) window.clearTimeout(evidenceFilterDebounceTimer);
    evidenceFilterDebounceTimer = null;
  }

  function applyEvidenceFiltersFromForm(form: HTMLFormElement, preserveFocus = true): void {
    cancelEvidenceFilterUpdate();
    if (!root.contains(form)) return;
    const validationMessage = validateEvidenceFilterRanges(form);
    const validationElement = form.querySelector<HTMLElement>("#evidence-filter-validation");
    if (validationMessage) {
      if (validationElement) {
        validationElement.textContent = validationMessage;
        validationElement.hidden = false;
      }
      return;
    }

    if (validationElement) {
      validationElement.textContent = "";
      validationElement.hidden = true;
    }
    const nextFilters = readEvidenceFiltersFromForm(form, evidenceFilters);
    if (JSON.stringify(nextFilters) === JSON.stringify(evidenceFilters)) return;
    if (preserveFocus) {
      pendingEvidenceFilterFocus = captureEvidenceFilterFocus(form);
    }
    evidenceFilters = nextFilters;
    selectedBidderDetailKey = null;
    selectedSourceProjectId = null;
    evidenceFiltersExpanded = true;
    render();
  }

  function captureEvidenceFilterFocus(form: HTMLFormElement): PendingEvidenceFilterFocus | null {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLInputElement || activeElement instanceof HTMLSelectElement)
      || !form.contains(activeElement)) {
      return null;
    }

    return {
      name: activeElement.name,
      selectionStart: activeElement instanceof HTMLInputElement ? activeElement.selectionStart : null,
      selectionEnd: activeElement instanceof HTMLInputElement ? activeElement.selectionEnd : null,
      districtMenuOpen: Boolean(form.querySelector<HTMLDetailsElement>(".district-multiselect")?.open)
    };
  }

  function restoreEvidenceFilterFocus(rootElement: HTMLElement, focus: PendingEvidenceFilterFocus | null): void {
    if (!focus) return;
    const control = [...rootElement.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#evidence-filters-form input, #evidence-filters-form select")]
      .find((candidate) => candidate.name === focus.name);
    if (!control) return;
    control.focus();
    if (control instanceof HTMLInputElement && focus.selectionStart !== null && focus.selectionEnd !== null) {
      control.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    }
    if (focus.districtMenuOpen) {
      const details = rootElement.querySelector<HTMLDetailsElement>("#evidence-filters-form .district-multiselect");
      if (details) details.open = true;
    }
  }

  function showProjectLineNotice(message: string): void {
    const noticeToken = ++projectLineNoticeToken;
    projectLineNotice = message;

    window.setTimeout(() => {
      if (projectLineNoticeToken !== noticeToken) {
        return;
      }

      projectLineNotice = null;
      root.querySelector<HTMLElement>("[data-project-line-notice]")?.remove();
    }, 4000);
  }

  function bindProjectMetadataEditor(rootElement: HTMLElement): void {
    rootElement.querySelectorAll<HTMLFormElement>("[data-project-editor-context]").forEach((form) => {
      const syncDraft = () => syncProjectMetadataDraft(form);
      form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")
        .forEach((input) => {
          input.addEventListener("input", syncDraft);
          input.addEventListener("change", syncDraft);
        });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        syncDraft();
        void saveProjectMetadataDraft(form);
      });
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-cancel-project-editor]").forEach((button) => {
      button.addEventListener("click", () => {
        projectMetadataDraft = null;
        render();
      });
    });
  }

  function syncProjectMetadataDraft(form: HTMLFormElement): void {
    const context = form.dataset.projectEditorContext === "manager" ? "manager" : "workspace";
    const mode = form.dataset.projectEditorMode === "edit" ? "edit" : "create";
    const formData = new FormData(form);
    const existingDraft = projectMetadataDraft?.context === context && projectMetadataDraft.mode === mode
      ? projectMetadataDraft
      : createProjectMetadataDraft(context, mode);
    projectMetadataDraft = {
      ...existingDraft,
      state: String(formData.get("state") || existingDraft.state || data.stateConfig.code),
      name: String(formData.get("name") || ""),
      location: String(formData.get("location") || ""),
      notes: String(formData.get("notes") || "")
    };
  }

  function createProjectMetadataDraft(
    context: "workspace" | "manager",
    mode: "create" | "edit",
    project: UserProject | null = null
  ): ProjectMetadataDraft {
    const state = project?.state ?? data.stateConfig.code;
    const name = project?.name ?? "";
    const location = project?.location ?? "";
    const notes = project?.notes ?? "";
    return {
      context,
      mode,
      projectId: project?.projectId ?? null,
      expectedRevision: project?.revision ?? null,
      state,
      name,
      location,
      notes,
      initialState: state,
      initialName: name,
      initialLocation: location,
      initialNotes: notes
    };
  }

  function isProjectMetadataDraftDirty(): boolean {
    const draft = projectMetadataDraft;
    return Boolean(draft && (
      draft.state !== draft.initialState
      || draft.name !== draft.initialName
      || draft.location !== draft.initialLocation
      || draft.notes !== draft.initialNotes
    ));
  }

  async function confirmDiscardProjectMetadataDraft(trigger?: HTMLElement | null): Promise<boolean> {
    if (!projectMetadataDraft) return true;
    if (isProjectMetadataDraftDirty() && !(await requestActionConfirmation(trigger ?? document.activeElement as HTMLElement | null, {
      title: "Discard unsaved Project changes?",
      message: "Your unsaved Project changes will be discarded.",
      confirmLabel: "Discard changes",
      tone: "destructive",
      placement: "modal"
    }))) return false;
    projectMetadataDraft = null;
    return true;
  }

  async function saveProjectMetadataDraft(form: HTMLFormElement): Promise<void> {
    const draft = projectMetadataDraft;
    if (!draft) return;
    const nameInput = form.elements.namedItem("name") as HTMLInputElement | null;
    const name = draft.name.trim();
    if (!name) {
      nameInput?.setCustomValidity("Enter a Project name.");
      nameInput?.reportValidity();
      return;
    }
    nameInput?.setCustomValidity("");

    if (draft.mode === "create") {
      try {
        await createAndOpenProject(name, draft.state, draft.location.trim(), draft.notes.trim());
      } catch (error) {
        projectStorageWarning = error instanceof Error ? error.message : "The Project could not be created.";
        setSaveStatus("failed");
        render();
      }
      return;
    }

    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === draft.projectId);
    if (!project) {
      projectStorageWarning = "The Project being edited is no longer available.";
      setSaveStatus("failed");
      render();
      return;
    }
    const location = draft.location.trim();
    const notes = draft.notes.trim();
    if (name === project.name && location === project.location && notes === project.notes) {
      projectMetadataDraft = null;
      render();
      return;
    }

    ensurePersistentStorageRequested();
    setSaveStatus("saving");
    try {
      const expectedRevision = draft.expectedRevision ?? project.revision;
      const saved = await projectRepository.saveProject({ ...project, name, location, notes }, expectedRevision);
      projectState = replaceProject(projectState, saved);
      if (getActiveProject(projectState, data.stateConfig.code)?.projectId === saved.projectId) {
        lastSavedAt = saved.updatedAt;
      }
      projectMetadataDraft = null;
      setSaveStatus(projectRepository.isPersistent ? "saved" : "failed");
      render();
    } catch (error) {
      projectStorageWarning = error instanceof ProjectConflictError
        ? error.message
        : "Project metadata could not be saved to browser storage.";
      if (error instanceof ProjectConflictError && getActiveProject(projectState, data.stateConfig.code)?.projectId === project.projectId) {
        projectReadOnly = true;
      }
      setSaveStatus("failed");
      render();
    }
  }

  function bindProjectWorkspace(rootElement: HTMLElement): void {
    let fixedItemsPanel: HTMLElement | null = null;
    let fixedItemsReturnFocus: HTMLElement | null = null;
    let fixedItemsOnCancel: (() => void) | null = null;
    const closeFixedItemsPanel = (cancelled = false): void => {
      fixedItemsPanel?.remove();
      fixedItemsPanel = null;
      if (cancelled) fixedItemsOnCancel?.();
      fixedItemsOnCancel = null;
      fixedItemsReturnFocus?.focus();
      fixedItemsReturnFocus = null;
    };
    const openFixedItemsPanel = (lineItemId: string, trigger: HTMLElement, onCancel?: () => void): void => {
      const project = getActiveProject(projectState, data.stateConfig.code);
      const line = project?.lineItems.find((item) => item.lineItemId === lineItemId);
      if (!project || !line || line.pricingMode !== "percentage" || projectReadOnly) return;
      if (fixedItemsPanel) closeFixedItemsPanel();
      fixedItemsReturnFocus = trigger;
      fixedItemsOnCancel = onCancel ?? null;
      const host = rootElement.querySelector<HTMLElement>(".project-workspace");
      if (!host) return;
      host.insertAdjacentHTML("beforeend", renderProjectFixedItemSelector(project, line));
      fixedItemsPanel = host.querySelector<HTMLElement>(".project-fixed-items-panel");
      if (!fixedItemsPanel) return;
      const panel = fixedItemsPanel;
      const search = panel.querySelector<HTMLInputElement>("[data-project-fixed-items-search]")!;
      const group = panel.querySelector<HTMLSelectElement>("[data-project-fixed-items-group]")!;
      const category = panel.querySelector<HTMLSelectElement>("[data-project-fixed-items-category]")!;
      const choices = [...panel.querySelectorAll<HTMLInputElement>("[data-project-fixed-item-choice]")];
      const calculation = calculateProject(project);
      const refresh = (): void => {
        const query = search.value.trim().toLocaleLowerCase();
        const selectedGroup = group.value.toLocaleLowerCase();
        let visible = 0;
        for (const row of panel.querySelectorAll<HTMLElement>("[data-project-fixed-item-row]")) {
          row.hidden = !((row.dataset.search ?? "").includes(query)
            && (!selectedGroup || row.dataset.group === selectedGroup)
            && (!category.value || row.dataset.category === category.value));
          if (!row.hidden) visible += 1;
        }
        panel.querySelector<HTMLElement>("[data-project-fixed-items-empty]")!.hidden = visible !== 0 || choices.length === 0;
        const chosen = choices.filter((input) => input.checked);
        const total = chosen.reduce((sum, input) => sum + (calculation.amountByLineId[input.value] ?? 0), 0);
        panel.querySelector<HTMLElement>("[data-project-fixed-items-summary]")!.textContent = `${chosen.length} selected · Base ${formatProjectCurrency(total)}`;
      };
      search.addEventListener("input", refresh);
      group.addEventListener("change", refresh);
      category.addEventListener("change", refresh);
      choices.forEach((choice) => choice.addEventListener("change", refresh));
      panel.querySelectorAll<HTMLButtonElement>("[data-project-fixed-items-cancel]").forEach((button) => button.addEventListener("click", () => closeFixedItemsPanel(true)));
      panel.querySelector<HTMLButtonElement>("[data-project-fixed-items-apply]")!.addEventListener("click", () => {
        const current = getActiveProject(projectState, data.stateConfig.code);
        if (!current || projectReadOnly || !current.lineItems.some((item) => item.lineItemId === lineItemId)) return;
        const selected = choices.filter((choice) => choice.checked).map((choice) => choice.value);
        fixedItemsPanel?.remove();
        fixedItemsPanel = null;
        fixedItemsOnCancel = null;
        fixedItemsReturnFocus = null;
        persistProjectState(updateProjectLineItem(projectState, current.projectId, lineItemId, {
          percentageBase: { kind: "selected_lines", lineItemIds: selected }
        }), true);
      });
      panel.addEventListener("keydown", (event) => {
        if (event.key === "Escape") { event.preventDefault(); closeFixedItemsPanel(true); }
      });
      refresh();
      search.focus();
    };

    rootElement.querySelectorAll<HTMLSelectElement>("[data-project-percentage-base]").forEach((select) => {
      select.addEventListener("change", () => {
        const lineId = select.dataset.projectPercentageBase ?? "";
        const project = getActiveProject(projectState, data.stateConfig.code);
        const line = project?.lineItems.find((item) => item.lineItemId === lineId);
        if (!project || !line || projectReadOnly) return;
        const currentBase = line.percentageBase ?? { kind: "construction_fixed" as const };
        const currentValue = currentBase.kind === "group" ? `group:${currentBase.group}` : currentBase.kind === "selected_lines" ? "selected_lines-current" : currentBase.kind;
        const value = select.value;
        if (value === "selected_lines") {
          openFixedItemsPanel(lineId, select, () => { select.value = currentValue; });
          return;
        }
        const base = value.startsWith("group:")
          ? { kind: "group" as const, group: value.slice(6) }
          : { kind: value as "all_fixed" | "construction_fixed" | "other_fixed" };
        persistProjectState(updateProjectLineItem(projectState, project.projectId, lineId, { percentageBase: base }), true);
      });
    });

    rootElement.querySelector<HTMLButtonElement>("#download-project-csv")?.addEventListener("click", () => {
      const activeProject = getActiveProject(projectState, data.stateConfig.code);

      if (activeProject) {
        downloadProjectCsv(activeProject, projectSort);
      }
    });

    const updateProjectCostSummaryInDom = (project: UserProject): void => {
      const calculation = calculateProject(project);
      rootElement.querySelector<HTMLElement>("[data-project-construction-cost]")!.textContent = formatProjectCurrency(calculation.summary.constructionCost);
      rootElement.querySelector<HTMLElement>("[data-project-other-cost]")!.textContent = formatProjectCurrency(calculation.summary.otherCost);
      rootElement.querySelector<HTMLElement>("[data-project-contingency-cost]")!.textContent = formatProjectCurrency(calculation.summary.contingencyCost);
      rootElement.querySelector<HTMLElement>("[data-project-total]")!.textContent = formatProjectCurrency(calculation.summary.totalProjectCost);
      for (const line of project.lineItems) {
        const total = rootElement.querySelector<HTMLElement>(`[data-project-line-total-id="${line.lineItemId}"]`);
        if (total) {
          const formatted = formatProjectLineTotal(calculation.amountByLineId[line.lineItemId] ?? 0);
          total.textContent = formatted.display;
          total.title = formatted.full;
          total.setAttribute("aria-label", `Total item cost: ${formatted.full}`);
        }
        const warning = rootElement.querySelector<HTMLElement>(`[data-project-percentage-warning="${line.lineItemId}"]`);
        if (warning) {
          warning.textContent = calculation.warningsByLineId[line.lineItemId] ?? "";
          warning.hidden = !calculation.warningsByLineId[line.lineItemId];
        }
      }
    };

    const updateProjectTotalsInDom = (row: HTMLTableRowElement, lineItemId: string): void => {
      const activeProject = getActiveProject(projectState, data.stateConfig.code);
      const lineItem = activeProject?.lineItems.find((candidate) => candidate.lineItemId === lineItemId);
      if (!activeProject || !lineItem) return;
      updateProjectCostSummaryInDom(activeProject);
    };

    rootElement.querySelectorAll<HTMLButtonElement>("[data-add-custom-project-line]").forEach((button) => {
      button.addEventListener("click", () => {
        const activeProject = getActiveProject(projectState, data.stateConfig.code);
        if (!activeProject || projectReadOnly) return;
        const lineItem = createCustomProjectLineItem(data.stateConfig.code);
        pendingFocus = { projectLineId: lineItem.lineItemId, field: "itemCode" };
        persistProjectState(addProjectLineItem(projectState, activeProject.projectId, lineItem), true);
      });
    });

    rootElement.querySelectorAll<HTMLAnchorElement>("[data-open-catalog-explorer]").forEach((link) => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const lineItemId = link.dataset.projectLineId ?? "";
        const activeProject = getActiveProject(projectState, data.stateConfig.code);
        const lineItem = activeProject?.lineItems.find((candidate) => candidate.lineItemId === lineItemId) ?? null;
        if (!lineItem || lineItem.lineItemType !== "catalog") return;

        cancelEvidenceFilterUpdate();
        projectOrigin = { projectId: activeProject!.projectId, lineItemId, agencyItemId: lineItem.agencyItemId };
        query = createFreshCatalogExplorerQuery(emptyQuery, lineItem);
        evidencePage = 0;
        evidenceFilters = createDefaultEvidenceFilters(query);
        evidenceSort = createDefaultEvidenceSort();
        itemPriceHistoryFilters = createDefaultItemPriceHistoryFilters();
        itemPriceHistorySort = createDefaultItemPriceHistorySort();
        excludedSummaryRowIds = new Set<string>();
        inflationAdjustmentEnabled = false;
        selectedBidderDetailKey = null;
        selectedSourceProjectId = null;
        evidenceFiltersExpanded = true;
        itemSearchCollapsed = true;
        activeView = "explorer";
        render();
      });
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-enable-project-line-description]").forEach((button) => {
      button.addEventListener("click", async () => {
        const activeProject = getActiveProject(projectState, data.stateConfig.code);
        const lineItemId = button.dataset.enableProjectLineDescription ?? "";
        const lineItem = activeProject?.lineItems.find((candidate) => candidate.lineItemId === lineItemId) ?? null;
        if (!activeProject || !lineItem || lineItem.lineItemType !== "catalog" || projectReadOnly) return;
        if (!(await requestActionConfirmation(button, {
          title: "Edit item description?",
          message: "This lets you replace the catalog description for this Project line.",
          confirmLabel: "Edit description"
        }))) return;

        pendingFocus = { projectLineId: lineItemId, field: "description" };
        persistProjectState(enableProjectLineDescriptionOverride(projectState, activeProject.projectId, lineItemId), true);
      });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-project-sort-key]").forEach((button) => {
      button.addEventListener("click", () => {
        const sortKey = button.dataset.projectSortKey as ProjectSortKey | undefined;

        if (!sortKey) {
          return;
        }

        projectSort = projectSort.key === sortKey
          ? {
              key: sortKey,
              direction: projectSort.direction === "asc" ? "desc" : "asc"
            }
          : {
              key: sortKey,
              direction: "asc"
            };
        render();
      });
    });

    rootElement.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-project-line-field]").forEach((input) => {
      const updateLine = (validate: boolean) => {
        const lineItemId = input.dataset.projectLineId ?? "";
        const activeProject = getActiveProject(projectState, data.stateConfig.code);
        const lineItem = activeProject?.lineItems.find((candidate) => candidate.lineItemId === lineItemId) ?? null;
        const row = input.closest("tr");

        if (!activeProject || !lineItem || !row) {
          return;
        }

        const quantityInput = row.querySelector<HTMLInputElement>('[data-project-line-field="quantity"]');
        const preferredUnitCostInput = row.querySelector<HTMLInputElement>('[data-project-line-field="preferredUnitCost"]');
        const groupInput = row.querySelector<HTMLInputElement>('[data-project-line-field="group"]');
        const notesInput = row.querySelector<HTMLInputElement>('[data-project-line-field="notes"]');
        const costCategoryInput = row.querySelector<HTMLSelectElement>('[data-project-line-field="costCategory"]');

        const quantityResult = readNullableProjectNumber(quantityInput);
        const preferredUnitCostResult = readNullableProjectCurrency(preferredUnitCostInput);
        if (!quantityResult.valid || !preferredUnitCostResult.valid) {
          if (validate) {
            const invalidInput = !quantityResult.valid ? quantityInput : preferredUnitCostInput;
            if (invalidInput) {
              invalidInput.setCustomValidity("Enter a non-negative number or leave this field blank.");
              invalidInput.reportValidity();
            }
          }
          return;
        }

        if (quantityInput) quantityInput.setCustomValidity("");
        if (preferredUnitCostInput) preferredUnitCostInput.setCustomValidity("");
        const itemCodeInput = lineItem.lineItemType === "custom"
          ? row.querySelector<HTMLInputElement>('[data-project-line-field="itemCode"]')
          : null;
        const descriptionInput = lineItem.lineItemType === "custom" || lineItem.descriptionOverrideEnabled
          ? row.querySelector<HTMLInputElement>('[data-project-line-field="description"]')
          : null;
        const unitInput = lineItem.lineItemType === "custom"
          ? row.querySelector<HTMLInputElement>('[data-project-line-field="unit"]')
          : null;
        const nextState = updateProjectLineItem(projectState, activeProject.projectId, lineItemId, {
          costCategory: costCategoryInput?.value as ProjectCostCategory | undefined,
          group: groupInput?.value ?? "",
          ...(lineItem.lineItemType === "custom" ? {
              itemCode: itemCodeInput?.value ?? "",
              description: descriptionInput?.value ?? "",
              unit: unitInput?.value ?? ""
            } : lineItem.descriptionOverrideEnabled ? {
              description: descriptionInput?.value ?? ""
            } : {}),
          quantity: quantityResult.value,
          preferredUnitCost: preferredUnitCostResult.value,
          notes: notesInput?.value ?? ""
        });
        persistProjectState(nextState, false);
        syncProjectGroupDatalists(rootElement, getActiveProject(projectState, data.stateConfig.code));
        updateProjectTotalsInDom(row, lineItemId);
      };
      input.addEventListener("input", () => {
        if (input.dataset.projectLineField === "preferredUnitCost" && input instanceof HTMLInputElement) {
          const prefix = input.closest(".project-line-currency")?.querySelector<HTMLElement>("[data-currency-prefix]");
          if (prefix) prefix.hidden = input.value.trimStart().startsWith("$");
        }
        if (input.dataset.projectLineField === "itemCode") {
          dismissedCatalogMatchByLineId.delete(input.dataset.projectLineId ?? "");
        }
        updateLine(false);
      });
      input.addEventListener("blur", () => {
        updateLine(true);
        if (input.dataset.projectLineField === "itemCode") {
          void confirmExactProjectCatalogMatch(input.dataset.projectLineId ?? "", input);
        }
        void queueProjectSave();
      });
      input.addEventListener("change", () => {
        if (input.dataset.projectLineField !== "costCategory") return;
        updateLine(true);
        void queueProjectSave();
      });
    });

    rootElement.querySelectorAll<HTMLInputElement>("[data-project-percentage-rate]").forEach((input) => {
      const update = (validate: boolean) => {
        const project = getActiveProject(projectState, data.stateConfig.code);
        if (!project || projectReadOnly) return;
        const rate = readOptionalFormNumber(input.value.trim());
        if (rate === null) {
          if (validate) { input.setCustomValidity("Enter a nonnegative percentage."); input.reportValidity(); }
          return;
        }
        input.setCustomValidity("");
        persistProjectState(updateProjectLineItem(projectState, project.projectId, input.dataset.projectPercentageRate ?? "", { percentageRate: rate }), false);
        const updated = getActiveProject(projectState, data.stateConfig.code);
        if (updated) updateProjectCostSummaryInDom(updated);
      };
      input.addEventListener("input", () => update(false));
      input.addEventListener("blur", () => {
        update(true);
        const project = getActiveProject(projectState, data.stateConfig.code);
        const savedLine = project?.lineItems.find((line) => line.lineItemId === input.dataset.projectPercentageRate);
        if (savedLine?.pricingMode === "percentage") input.value = String(savedLine.percentageRate ?? 0);
        void queueProjectSave();
      });
    });
    rootElement.querySelectorAll<HTMLButtonElement>("[data-project-pricing-mode]").forEach((button) => {
      button.addEventListener("click", async () => {
        const project = getActiveProject(projectState, data.stateConfig.code);
        if (!project || projectReadOnly) return;
        const id = button.dataset.projectLineId ?? "";
        const line = project.lineItems.find((item) => item.lineItemId === id);
        const mode = button.dataset.projectPricingMode === "percentage" ? "percentage" : "fixed";
        if (!line || (line.pricingMode ?? "fixed") === mode) return;
        if (mode === "percentage") {
          const dependent = project.lineItems.find((item) => item.pricingMode === "percentage" && item.percentageBase?.kind === "selected_lines" && item.percentageBase.lineItemIds.includes(id));
          if (dependent) {
            window.alert(`Reassign the percentage base for ${dependent.description || "the percentage item"} before changing this item to a percentage.`);
            return;
          }
          if ((line.quantity !== null || line.preferredUnitCost !== null || line.unit.trim()) && !(await requestActionConfirmation(button, {
            title: "Switch to percentage pricing?",
            message: "This clears the item's quantity, unit cost, and unit.",
            confirmLabel: "Switch to %",
            tone: "destructive"
          }))) return;
        } else if ((line.percentageRate ?? 0) > 0 && !(await requestActionConfirmation(button, {
          title: "Switch to fixed pricing?",
          message: "This clears the item's percentage rate and base.",
          confirmLabel: "Switch to $",
          tone: "destructive"
        }))) return;
        const nextState = setProjectLinePricingMode(projectState, project.projectId, id, mode);
        if (nextState !== projectState) persistProjectState(nextState, true);
      });
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-remove-project-line-id]").forEach((button) => {
      button.addEventListener("click", async () => {
        let activeProject = getActiveProject(projectState, data.stateConfig.code);
        const lineItemId = button.dataset.removeProjectLineId ?? "";

        if (!activeProject || !lineItemId) {
          return;
        }

        const removedLine = activeProject.lineItems.find((line) => line.lineItemId === lineItemId);
        if (!removedLine) return;
        const dependents = activeProject.lineItems.filter((line) => line.pricingMode === "percentage" && line.percentageBase?.kind === "selected_lines" && line.percentageBase.lineItemIds.includes(lineItemId));
        const dependentLabels = dependents.map((line) => `"${line.description.trim() || line.itemCode.trim() || "Percentage item"}" (${line.percentageRate ?? 0}%)`);
        const removedLabel = removedLine.description.trim() || removedLine.itemCode.trim() || "this item";
        const confirmationMessage = dependents.length
          ? `"${removedLabel}" is included in the Selected Items base for ${dependentLabels.join(", ")}. Removing it will recalculate the percentage line.`
          : "This Project line will be removed. A revision will be saved before removal.";
        if (!(await requestActionConfirmation(button, {
          title: dependents.length ? "Remove item from percentage base?" : "Remove this item?",
          message: confirmationMessage,
          confirmLabel: "Remove item",
          tone: "destructive"
        }))) {
          return;
        }

        if (!(await flushPendingProjectSave())) return;
        activeProject = getActiveProject(projectState, data.stateConfig.code);
        if (!activeProject) return;
        await projectRepository.createRevision(activeProject, "Before line removal");
        persistProjectState(removeProjectLineItem(projectState, activeProject.projectId, lineItemId), true);
      });
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-open-project-manager], [data-project-manager-shortcut]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!(await confirmDiscardProjectMetadataDraft(button))) return;
        activeView = "project";
        projectSubview = "manager";
        render();
      });
    });
    rootElement.querySelectorAll<HTMLButtonElement>("[data-activate-project]").forEach((button) => {
      button.addEventListener("click", () => void activateProject(button.dataset.activateProject ?? ""));
    });
    rootElement.querySelectorAll<HTMLButtonElement>("[data-start-new-project]").forEach((button) => {
      button.addEventListener("click", () => void startNewProject());
    });
    rootElement.querySelectorAll<HTMLButtonElement>("[data-edit-active-project]").forEach((button) => {
      button.addEventListener("click", () => void startProjectMetadataEdit("workspace", getActiveProject(projectState, data.stateConfig.code)?.projectId ?? ""));
    });
    rootElement.querySelector<HTMLButtonElement>("[data-take-over-project]")?.addEventListener("click", (event) => {
      const projectId = (event.currentTarget as HTMLButtonElement).dataset.takeOverProject ?? "";
      editCoordinator.takeOver(projectId);
      projectReadOnly = false;
      projectStorageWarning = null;
      render();
    });
  }

  async function confirmExactProjectCatalogMatch(lineItemId: string, trigger: HTMLElement): Promise<void> {
    const activeProject = getActiveProject(projectState, data.stateConfig.code);
    const lineItem = activeProject?.lineItems.find((candidate) => candidate.lineItemId === lineItemId) ?? null;
    if (!activeProject || !lineItem || lineItem.lineItemType !== "custom") return;

    const normalizedCode = lineItem.itemCode.trim().toUpperCase();
    if (!normalizedCode || dismissedCatalogMatchByLineId.get(lineItemId) === normalizedCode) return;

    const agencyItem = findExactProjectCatalogItem(
      data.agencyItems,
      activeProject.state,
      data.stateConfig.defaultAgencyId,
      normalizedCode
    );
    if (!agencyItem) return;

    const duplicateExists = activeProject.lineItems.some((candidate) =>
      candidate.lineItemId !== lineItemId && candidate.agencyItemId === agencyItem.agencyItemId
    );
    const accepted = await requestActionConfirmation(trigger, {
      title: duplicateExists ? "Add another matching item?" : "Use the catalog item?",
      message: `Use ${agencyItem.itemCode} — ${agencyItem.officialDescription} (${agencyItem.officialUnit})${agencyItem.itemStatus === "historical" ? " [Historical item]" : ""} for this Project line?`,
      confirmLabel: duplicateExists ? "Add matching item" : "Use catalog item"
    });
    if (!accepted) {
      dismissedCatalogMatchByLineId.set(lineItemId, normalizedCode);
      return;
    }

    dismissedCatalogMatchByLineId.delete(lineItemId);
    persistProjectState(
      replaceProjectLineItem(
        projectState,
        activeProject.projectId,
        lineItemId,
        linkProjectLineItemToCatalog(lineItem, agencyItem)
      ),
      true
    );
  }

  function bindProjectManager(rootElement: HTMLElement): void {
    rootElement.querySelector<HTMLButtonElement>("[data-close-project-manager]")?.addEventListener("click", async (event) => {
      if (!(await confirmDiscardProjectMetadataDraft(event.currentTarget as HTMLElement))) return;
      projectSubview = "workspace";
      render();
    });

    const filterForm = rootElement.querySelector<HTMLFormElement>("#project-manager-filter-form");
    filterForm?.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select").forEach((input) => {
      input.addEventListener("change", () => {
        const formData = new FormData(filterForm);
        projectManagerFilters = {
          query: String(formData.get("query") || ""),
          state: String(formData.get("state") || "all"),
          status: formData.get("status") === "archived" ? "archived" : "active"
        };
        render();
      });
    });

    rootElement.querySelectorAll<HTMLButtonElement>("[data-open-project]").forEach((button) => button.addEventListener("click", () => void activateProject(button.dataset.openProject ?? "")));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-edit-project]").forEach((button) => button.addEventListener("click", () => void startProjectMetadataEdit("manager", button.dataset.editProject ?? "")));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-duplicate-project]").forEach((button) => button.addEventListener("click", () => void duplicateProject(button.dataset.duplicateProject ?? "")));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-backup-project]").forEach((button) => button.addEventListener("click", () => void backupProject(button.dataset.backupProject ?? "")));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-archive-project]").forEach((button) => button.addEventListener("click", () => void archiveProject(button.dataset.archiveProject ?? "", button)));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-restore-project]").forEach((button) => button.addEventListener("click", () => void restoreArchivedProject(button.dataset.restoreProject ?? "")));
    rootElement.querySelectorAll<HTMLButtonElement>("[data-delete-project]").forEach((button) => button.addEventListener("click", () => void deleteArchivedProject(button.dataset.deleteProject ?? "", button)));
  }

  async function startNewProject(): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    projectMetadataDraft = createProjectMetadataDraft("workspace", "create");
    activeView = "project";
    projectSubview = "workspace";
    render();
  }

  async function startProjectMetadataEdit(context: "workspace" | "manager", projectId: string): Promise<void> {
    if (!projectId || !(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId);
    if (!project) return;
    if (context === "workspace" && projectReadOnly) return;
    projectMetadataDraft = createProjectMetadataDraft(context, "edit", project);
    if (context === "workspace") {
      activeView = "project";
      projectSubview = "workspace";
    }
    render();
  }

  async function createAndOpenProject(name: string, stateCode: string, location = "", notes = ""): Promise<void> {
    await openNewProject(createUserProject(name, stateCode, location, notes));
  }

  let planningCatalog: Map<string, CatalogEntry> | null = null;

  /** Catalog record for a Planning price-table item id, used when a Planning alternative becomes a Project. */
  function planningCatalogEntry(agencyItemId: string): CatalogEntry | null {
    planningCatalog ??= new Map(data.agencyItems.map((item) => [item.agencyItemId, {
      agencyId: item.agencyId,
      agencyItemId: item.agencyItemId,
      itemCode: item.itemCode,
      description: item.officialDescription,
      unit: item.officialUnit
    }]));
    return planningCatalog.get(agencyItemId) ?? null;
  }

  /** Saves a new Project and opens it in the Project workspace. */
  /** Returns false when pending edits to the active Project could not be saved first; nothing is created then. */
  async function openNewProject(draft: UserProject): Promise<boolean> {
    if (!(await flushPendingProjectSave())) return false;
    const stateCode = draft.state;
    const project = await projectRepository.createProject(draft);
    projectState = addProject(projectState, project);
    await projectRepository.setActiveProjectId(stateCode, project.projectId);
    ensurePersistentStorageRequested();
    projectMetadataDraft = null;
    if (stateCode !== data.stateConfig.code) {
      cleanupProjectSession();
      onStateChange(stateCode, "project");
      return true;
    }
    projectReadOnly = !(await editCoordinator.claim(project.projectId));
    activeView = "project";
    projectSubview = "workspace";
    lastSavedAt = project.updatedAt;
    saveStatus = "saved";
    render();
    return true;
  }

  async function activateProject(projectId: string): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId && candidate.status === "active");
    if (!project) return;
    projectOrigin = null;
    projectState = setActiveProject(projectState, project.projectId, project.state);
    await projectRepository.setActiveProjectId(project.state, project.projectId);
    if (project.state !== data.stateConfig.code) {
      cleanupProjectSession();
      onStateChange(project.state, "project");
      return;
    }
    projectReadOnly = !(await editCoordinator.claim(project.projectId));
    projectSubview = "workspace";
    lastSavedAt = project.updatedAt;
    saveStatus = "idle";
    render();
  }

  async function duplicateProject(projectId: string): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    const source = projectState.projects.find((project) => project.projectId === projectId);
    if (!source) return;
    const duplicate = await projectRepository.createProject(duplicateUserProject(source));
    projectState = addProject(projectState, duplicate);
    await projectRepository.setActiveProjectId(duplicate.state, duplicate.projectId);
    await activateProject(duplicate.projectId);
  }

  async function archiveProject(projectId: string, trigger?: HTMLElement): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId);
    if (!project || !(await requestActionConfirmation(trigger ?? document.activeElement as HTMLElement | null, {
      title: `Archive ${project.name || "this Project"}?`,
      message: "The Project will move to Archived Projects. You can restore it later.",
      confirmLabel: "Archive Project",
      placement: "modal"
    }))) return;
    await projectRepository.createRevision(project, "Before archive");
    const saved = await projectRepository.saveProject({ ...project, status: "archived", archivedAt: new Date().toISOString() }, project.revision);
    projectState = replaceProject(projectState, saved);
    if (projectState.activeProjectIdByState[project.state] === projectId) {
      editCoordinator.release();
      projectReadOnly = false;
      const replacement = projectState.projects.filter((candidate) => candidate.state === project.state && candidate.status === "active")
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null;
      projectState = setActiveProject(projectState, replacement?.projectId ?? null, project.state);
      await projectRepository.setActiveProjectId(project.state, replacement?.projectId ?? null);
    }
    render();
  }

  async function restoreArchivedProject(projectId: string): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId);
    if (!project) return;
    const saved = await projectRepository.saveProject({ ...project, status: "active", archivedAt: null }, project.revision);
    projectState = replaceProject(projectState, saved);
    projectManagerFilters = { ...projectManagerFilters, status: "active" };
    render();
  }

  async function deleteArchivedProject(projectId: string, trigger?: HTMLElement): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId && candidate.status === "archived");
    if (!project || !(await requestActionConfirmation(trigger ?? document.activeElement as HTMLElement | null, {
      title: `Permanently delete ${project.name || "this Project"}?`,
      message: "This archived Project and its saved revisions will be permanently deleted.",
      confirmLabel: "Delete Project",
      tone: "destructive",
      placement: "modal"
    }))) return;
    try {
      await projectRepository.deleteProject(projectId);
      projectState = removeProjectFromState(projectState, projectId);
      projectStorageWarning = null;
      render();
    } catch (error) {
      projectStorageWarning = error instanceof Error ? error.message : "The archived Project could not be deleted.";
      render();
    }
  }

  async function backupProject(projectId: string): Promise<void> {
    if (!(await flushPendingProjectSave())) return;
    const project = projectState.projects.find((candidate) => candidate.projectId === projectId);
    if (!project) return;
    downloadProjectBackup(project);
    const saved = await projectRepository.recordBackup(project.projectId, project.revision);
    projectState = replaceProject(projectState, saved);
    render();
  }

  async function openExcelImportWizard(): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    excelImportReadyDraft = null;
    excelImportProjectToOpenAfterCommit = null;
    excelImportController?.dispose();
    const activeProject = getActiveProject(projectState, data.stateConfig.code);
    let controller: ExcelImportController;
    controller = new ExcelImportController({
      currentStateCode: data.stateConfig.code,
      currentAgencyId: data.stateConfig.defaultAgencyId,
      agencyItems: data.agencyItems,
      activeProject,
      projectState,
      states: data.manifest.states,
      loadAgencyItemsForState: (stateCode) => loadStateAgencyItems(data.manifest, stateCode),
      onRender: render,
      onClose: () => {
        if (excelImportController === controller) excelImportController = null;
        excelImportReadyDraft = null;
        render();
      },
      onReady: (draft) => {
        excelImportReadyDraft = draft;
      },
      onCommit: (draft) => commitExcelImport(controller, draft),
      onCommitted: (draft) => {
        const project = excelImportProjectToOpenAfterCommit;
        excelImportProjectToOpenAfterCommit = null;
        if (!project
          || draft.destinationProjectMode !== "new"
          || project.state !== draft.state
          || projectState.activeProjectIdByState[project.state] !== project.projectId) return;
        cleanupProjectSession();
        onStateChange(project.state, "project");
      },
      onDownloadReport: (draft, committed) => downloadExcelImportReport(draft, committed)
    });
    excelImportController = controller;
    activeView = "project";
    projectSubview = "workspace";
    controller.open();
  }

  async function openBackupImportWizard(): Promise<void> {
    if (!(await confirmDiscardProjectMetadataDraft())) return;
    if (!(await flushPendingProjectSave())) return;
    excelImportController?.dispose();
    excelImportController = null;
    let importedProjectId: string | null = null;
    backupImportController = new ProjectBackupImportController({
      projects: projectState.projects,
      activeProjectId: getActiveProject(projectState, data.stateConfig.code)?.projectId ?? null,
      currentState: data.stateConfig.code,
      onRender: render,
      onClose: () => {
        backupImportController = null;
        if (importedProjectId) void activateProject(importedProjectId);
        else render();
      },
      onCommit: async (project, expectedRevision) => {
        if (!projectRepository.isPersistent) throw new Error("Browser storage is unavailable, so the Project backup cannot be saved.");
        const saved = expectedRevision === null
          ? await projectRepository.createProject(project)
          : await projectRepository.applyBackupMerge(project, expectedRevision);
        projectState = expectedRevision === null ? addProject(projectState, saved) : replaceProject(projectState, saved);
        importedProjectId = saved.projectId;
        return expectedRevision === null
          ? `${saved.lineItems.length} items imported into ${saved.name}.`
          : `Selected backup changes saved to ${saved.name}.`;
      }
    });
    activeView = "project";
    projectSubview = "workspace";
    render();
  }

  async function commitExcelImport(controller: ExcelImportController, draft: ExcelImportReadyDraft): Promise<string> {
    excelImportProjectToOpenAfterCommit = null;
    if (!projectRepository.isPersistent) {
      throw new Error("Browser storage is unavailable, so this import cannot be committed durably. Keep the report and try again after storage is restored.");
    }
    if (draft.existingItemPlan?.errors.length) throw new Error("Resolve the existing-item update choices before importing.");
    const acceptedLines = draft.existingItemPlan?.additions.map((line) => structuredClone(line)) ?? draft.resolvedRows
      .filter((row) => row.lineItem && (row.outcome === "imported" || row.outcome === "imported-incomplete"))
      .map((row) => row.lineItem!)
      .map((lineItem) => structuredClone(lineItem));
    const updatedLines = draft.existingItemPlan?.updates.map((line) => structuredClone(line)) ?? [];
    if (!acceptedLines.length && !updatedLines.length) {
      throw new Error("No rows are ready to import. Resolve or exclude every failed row first.");
    }

    if (draft.destinationProjectMode === "active") {
      if (!draft.baseProjectId || draft.baseProjectRevision === null) {
        throw new ExcelImportNeedsReviewError("The active Project baseline is missing. Return to review and prepare the import again.");
      }
      if (projectReadOnly || !editCoordinator.owns(draft.baseProjectId)) {
        throw new Error("This Project is read-only in this browser tab. Take over editing before committing the import.");
      }
      if (!(await flushPendingProjectSave())) {
        throw new Error("Pending Project edits could not be saved. The import draft was retained.");
      }
      const current = getActiveProject(projectState, data.stateConfig.code);
      if (!current || current.projectId !== draft.baseProjectId || current.state !== draft.state || current.status !== "active" || current.revision !== draft.baseProjectRevision) {
        if (current?.projectId === draft.baseProjectId) controller.refreshDestinationProject(current);
        throw new ExcelImportNeedsReviewError("The active Project changed while this import was open. Review the rows again before committing.");
      }
      if (!editCoordinator.owns(current.projectId) || projectReadOnly) {
        throw new Error("Editing ownership was lost before the import could be committed. The draft was retained.");
      }
      let saved: UserProject;
      try {
        saved = await projectRepository.applyProjectImport(
          current,
          acceptedLines,
          updatedLines,
          current.revision,
          `Before Excel import ${draft.fileName}`
        );
      } catch (error) {
        if (error instanceof ProjectConflictError) {
          const latest = await projectRepository.getProject(current.projectId);
          if (latest) projectState = replaceProject(projectState, latest);
          controller.refreshDestinationProject(latest);
          throw new ExcelImportNeedsReviewError("The active Project changed during the import save. Review the rows again before committing.");
        }
        throw error;
      }
      projectState = replaceProject(projectState, saved);
      persistedChangeVersion = localChangeVersion;
      lastSnapshotRevision = saved.revision;
      lastSavedAt = saved.updatedAt;
      saveStatus = "saved";
      projectStorageWarning = null;
      return `${acceptedLines.length} added; ${updatedLines.length} updated. The report remains available for download.`;
    }

    const name = draft.newProjectName.trim();
    if (!name) throw new Error("Enter a name for the new Project before committing the import.");
    const newProject = createUserProject(name, draft.state);
    newProject.lineItems = acceptedLines;
    const saved = await projectRepository.createProject(newProject);
    projectState = addProject(projectState, saved);
    ensurePersistentStorageRequested();
    let activated = false;
    try {
      await projectRepository.setActiveProjectId(saved.state, saved.projectId);
      projectState = setActiveProject(projectState, saved.projectId, saved.state);
      activated = true;
    } catch {
      projectStorageWarning = "The imported Project was saved, but it could not be activated automatically. Open it from Project Manager.";
    }
    if (activated && saved.state !== data.stateConfig.code) {
      excelImportProjectToOpenAfterCommit = { projectId: saved.projectId, state: saved.state };
    }
    if (saved.state === data.stateConfig.code) {
      projectReadOnly = !(await editCoordinator.claim(saved.projectId));
      lastSavedAt = saved.updatedAt;
      saveStatus = "saved";
    }
    excelImportReadyDraft = draft;
    return `${acceptedLines.length} imported into ${saved.name}; ${draft.resolvedRows.length - acceptedLines.length} not imported. The report remains available for download.`;
  }

  function bindImportControls(rootElement: HTMLElement): void {
    rootElement.querySelectorAll<HTMLButtonElement>("[data-start-excel-import]").forEach((button) => {
      button.addEventListener("click", () => openExcelImportWizard());
    });
    rootElement.querySelectorAll<HTMLButtonElement>("[data-import-project]").forEach((button) => {
      button.addEventListener("click", () => { void openBackupImportWizard(); });
    });
  }

  async function requestPersistentStorage(): Promise<void> {
    try { await navigator.storage?.persist?.(); } catch { /* Persistence is a best-effort browser permission. */ }
  }

  function ensurePersistentStorageRequested(): void {
    if (storagePersistenceRequested) return;
    storagePersistenceRequested = true;
    void requestPersistentStorage();
  }

  function cleanupProjectSession(): void {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    excelImportController?.dispose();
    excelImportController = null;
    backupImportController = null;
    excelImportReadyDraft = null;
    editCoordinator.close();
    projectRepository.close();
    if (snapshotTimer !== null) window.clearInterval(snapshotTimer);
    snapshotTimer = null;
  }

  snapshotTimer = window.setInterval(() => {
    const project = getActiveProject(projectState, data.stateConfig.code);
    if (project && project.revision > lastSnapshotRevision) {
      lastSnapshotRevision = project.revision;
      void projectRepository.createRevision(project, "Periodic autosave snapshot");
    }
  }, 300000);
  render();
}

function syncProjectGroupDatalists(rootElement: HTMLElement, project: UserProject | null): void {
  const groups = projectGroupSuggestions(project);
  rootElement.querySelectorAll<HTMLDataListElement>("[data-project-group-options]").forEach((datalist) => {
    datalist.replaceChildren(...groups.map((group) => {
      const option = document.createElement("option");
      option.value = group;
      return option;
    }));
  });
}

function applyPendingFocus(root: HTMLElement, pendingFocus: PendingFocus | null): void {
  if (!pendingFocus) {
    return;
  }

  if (pendingFocus === "sourceLauncher") {
    root.querySelector<HTMLElement>("[data-open-source-review]")?.focus();
    return;
  }

  if (pendingFocus === "sourceList") {
    root.querySelector<HTMLElement>("#source-review-title")?.focus();
    return;
  }

  if (pendingFocus === "sourceDetail") {
    root.querySelector<HTMLElement>("#source-review-detail-title")?.focus();
    return;
  }

  if ("projectLineId" in pendingFocus) {
    [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-project-line-field]")]
      .find((input) => input.dataset.projectLineId === pendingFocus.projectLineId && input.dataset.projectLineField === pendingFocus.field)
      ?.focus();
    return;
  }

  const projectButton = [...root.querySelectorAll<HTMLButtonElement>("[data-bid-tab-project-id]")]
    .find((button) => button.dataset.bidTabProjectId === pendingFocus.sourceProjectId);
  projectButton?.focus();
}

function renderViewTab(view: AppView, label: string, activeView: AppView): string {
  const isActive = view === activeView;

  return `
    <button
      type="button"
      class="app-view-tab ${isActive ? "app-view-tab--active" : ""}"
      data-app-view="${view}"
      aria-current="${isActive ? "page" : "false"}"
    >
      ${escapeHtml(label)}
    </button>
  `;
}

function includedEvidenceRows(rows: EvidenceRow[], excludedRowIds: ReadonlySet<string>): EvidenceRow[] {
  return rows.filter((row) => !excludedRowIds.has(row.rowId));
}

function buildProjectEvidenceContext(
  result: ReturnType<typeof buildEvidenceResult>,
  includedRows: EvidenceRow[],
  includedStats: EvidenceStats | null,
  includedSummaryStats: EvidenceSummaryStats,
  inflationAdjustmentEnabled: boolean,
  inflationAdjustedSummary: InflationAdjustedSummary | null,
  costSource: ProjectEvidenceContext["costSource"]
): ProjectEvidenceContext {
  const summaryStats = inflationAdjustmentEnabled
    ? inflationAdjustedSummary?.summaryStats ?? { awarded: null, average: null, engineer: null }
    : includedSummaryStats;
  const inflationTargetPeriodLabel = inflationAdjustedSummary?.targetPeriod?.periodLabel ?? null;

  return {
    query: { ...result.query },
    filters: {
      ...result.filters,
      districts: [...result.filters.districts]
    },
    sort: { ...result.sort },
    includedRowCount: includedRows.length,
    includedObservationIds: uniqueValues(includedRows.flatMap((row) => row.observationIds)),
    summarySnapshot: {
      awarded: inflationAdjustmentEnabled ? inflationAdjustedSummary?.stats ?? null : includedStats,
      average: summaryStats.average,
      engineer: summaryStats.engineer,
      inflationAdjustmentEnabled,
      inflationTargetPeriodLabel,
      valuesAreInflationAdjusted: inflationAdjustmentEnabled && Boolean(inflationTargetPeriodLabel)
    },
    costSource
  };
}

function readRequiredPositiveNumber(input: HTMLInputElement | null, message: string): number | null {
  if (!input) {
    return null;
  }

  input.setCustomValidity("");
  const value = readOptionalFormNumber(input.value);

  if (value === null || value <= 0) {
    input.setCustomValidity(message);
    input.reportValidity();
    return null;
  }

  return value;
}

function readRequiredPositiveCurrency(input: HTMLInputElement | null, message: string): number | null {
  if (!input) return null;
  input.setCustomValidity("");
  const value = parseProjectCurrency(input.value);
  if (value === null || value <= 0) {
    input.setCustomValidity(message);
    input.reportValidity();
    return null;
  }
  return value;
}

function validateEvidenceFilterRanges(form: HTMLFormElement): string | null {
  const minimumDateInput = form.elements.namedItem("letDateMin") as HTMLInputElement | null;
  const maximumDateInput = form.elements.namedItem("letDateMax") as HTMLInputElement | null;
  if (minimumDateInput && maximumDateInput) {
    const minimumDate = minimumDateInput.value.trim();
    const maximumDate = maximumDateInput.value.trim();
    if (minimumDate && !normalizeEvidenceDate(minimumDate)) {
      return "Let date From must be a valid date.";
    }
    if (maximumDate && !normalizeEvidenceDate(maximumDate)) {
      return "Let date To must be a valid date.";
    }
    if (minimumDate && maximumDate && minimumDate > maximumDate) {
      return "Let date To must be on or after From.";
    }
  }

  const ranges: Array<{ min: string; max: string; label: string }> = [
    { min: "quantityMin", max: "quantityMax", label: "Quantity" },
    { min: "priceMin", max: "priceMax", label: "Price" }
  ];

  for (const range of ranges) {
    const minimumInput = form.elements.namedItem(range.min) as HTMLInputElement | null;
    const maximumInput = form.elements.namedItem(range.max) as HTMLInputElement | null;
    if (!minimumInput || !maximumInput) continue;

    const minimumText = minimumInput.value.trim();
    const maximumText = maximumInput.value.trim();
    const minimum = readOptionalFormNumber(minimumText);
    const maximum = readOptionalFormNumber(maximumText);

    if (minimumText && minimum === null) {
      return `${range.label} minimum must be a non-negative number.`;
    }
    if (maximumText && maximum === null) {
      return `${range.label} maximum must be a non-negative number.`;
    }
    if (minimum !== null && maximum !== null && minimum > maximum) {
      return `${range.label} maximum must be greater than or equal to minimum.`;
    }
  }

  return null;
}

function readOptionalFormNumber(value: string): number | null {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return null;
  }

  const numberValue = Number(trimmedValue);
  return Number.isFinite(numberValue) && numberValue >= 0 ? numberValue : null;
}

function readNullableProjectNumber(input: HTMLInputElement | null): { value: number | null; valid: boolean } {
  const rawValue = input?.value.trim() ?? "";
  if (!rawValue) return { value: null, valid: true };
  const value = readOptionalFormNumber(rawValue);
  return { value, valid: value !== null };
}

function parseProjectCurrency(raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value.replace(/[$,]/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readNullableProjectCurrency(input: HTMLInputElement | null): { value: number | null; valid: boolean } {
  const raw = input?.value.trim() ?? "";
  if (!raw) return { value: null, valid: true };
  const value = parseProjectCurrency(raw);
  return { value, valid: value !== null };
}

function formatProjectCurrency(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value >= 100 ? 0 : 2
  }).format(value);
}

function roundToHundredth(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatDecimalInput(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}

function defaultSortDirection(sortKey: EvidenceSortKey): "asc" | "desc" {
  return sortKey === "letDate" || sortKey.endsWith("Price") || sortKey === "quantity" || sortKey === "bidCount"
    ? "desc"
    : "asc";
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)];
}

function saveStatusText(status: SaveStatus, lastSavedAt: string | null): string {
  if (status === "saving") return "Saving…";
  if (status === "failed") return "Project save failed";
  if (!lastSavedAt) return "";
  const date = new Date(lastSavedAt);
  return Number.isNaN(date.valueOf())
    ? "Project saved"
    : `Project saved at ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    };

    return replacements[char];
  });
}
