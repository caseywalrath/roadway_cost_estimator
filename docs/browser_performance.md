# Browser Performance Comparison

Measured November 20, 2026. Baseline: `0add5a4`. Optimized version: contract-specific bidder-price loading and 100-row Matching Projects pages on `codex/contract-bidder-loading-and-evidence-paging`.

## Conditions

- Production Vite builds, Python static server at `http://127.0.0.1:4174/`.
- Headless Chromium 156.0.8078.4, Intel Core i5-1335U, 12 logical CPUs, 16.85 GB physical RAM, 1440 × 1000 viewport.
- No CPU or network throttling. Fresh isolated browser contexts with empty Project storage; the browser process and OS filesystem cache are reused.
- Three fresh-browser-cache navigations and three same-context reloads per state. Time includes loading, parsing, relationship maps, initial UI, and two animation frames.
- Seven UI searches per item; values below are medians through two animation frames after submit. They include evidence computation, HTML/DOM replacement, event binding, layout, and frame scheduling. Item lookup/selection is excluded.
- Retained JavaScript heap measured after forced garbage collection. First bidder-detail timing and before/after-detail memory were measured once per state. No reliable transient-peak measurement is claimed.

## Results

| Metric | Iowa before → after | South Dakota before → after |
| --- | --- | --- |
| Initial load, median | 4.79 → 3.58 s | 5.12 → 3.93 s |
| Repeat reload, median | 4.34 → 3.37 s | 4.17 → 3.45 s |
| Initial retained JS heap | 157.3 → 157.3 MB | 179.2 → 179.3 MB |
| First bidder detail | 4.93 → 0.17 s | 5.79 → 0.18 s |
| Retained JS heap after closing detail | 276.2 → 158.5 MB | 324.4 → 180.8 MB |
| Moderate-result search | 166.5 → 134.5 ms | 346.5 → 183.0 ms |
| Mobilization search | 1,118.9 → 187.7 ms | 1,064.8 → 166.9 ms |
| First-detail data body, including index | 52.98 → 0.26 MB | 65.74 → 0.34 MB |
| Chromium private bytes after detail | 496.6 → 353.7 MB | 560.4 → 379.6 MB |

MB is decimal. Chromium private bytes include browser/runtime committed allocations and are not equivalent to resident physical memory or app-only heap.

| Search case | Item code | Total matching rows | Rendered rows before → after |
| --- | --- | --- | --- |
| Iowa moderate | `2301-1033080` | 86 | 86 → 86 |
| Iowa mobilization | `2533-4980005` | 1,514 | 1,514 → 100 |
| South Dakota moderate | `120E1000` | 118 | 118 → 100 |
| South Dakota mobilization | `009E0010` | 1,134 | 1,134 → 100 |

Query-only measurements use the same evidence functions without table rendering, with ten warmups and twenty timed calls. Iowa moderate/mobilization medians were 11.8/51.8 ms before and 7.8/44.3 ms after; South Dakota medians were 17.9/37.0 ms before and 12.9/46.1 ms after. The query algorithm was not changed; these varying small values support targeting the rendering path rather than claiming a faster query engine.

## Interpretation and Limits

- Mobilization UI latency fell about 83–84%; bidder-detail latency fell about 97%. Retained heap after the first detail fell about 43–44%.
- Initial state tables still load in full, so initial retained heap is effectively unchanged. Faster observed initial loading is not evidence of a targeted startup optimization; small sample counts, cache state, and shared-machine activity affect timings.
- Each visited contract is cached for the active state. Opening more contracts adds their prices; the change avoids loading every contract on the first detail request.
- Localhost results exclude internet latency and production HTTP compression/cache behavior. Repeat reloads transferred most large table data and are not fully cached-load measurements. Desktop headless results are not mobile performance measurements.
- Canonical bidder CSVs remain committed; generated contract CSVs and indexes are ignored and rebuilt by Vite. This change targets browser loading and memory, not repository storage reduction.

## Verification and Reproduction

`scripts/benchmark_browser.cjs <output.json>` records the load, UI-search, resource, and memory samples. Supply Playwright/Chromium through installed tooling or `PLAYWRIGHT_MODULE` and `BROWSER_EXECUTABLE`; `BENCHMARK_URL` overrides the preview URL. Build using the canonical commands in `codex.md`, then serve `dist-check` on port 4174. Process-memory snapshots use Windows PowerShell.

Typecheck, production build, canonical data validation, four generator tests, ten loader tests, and two pagination-helper tests passed. All 485,305 bidder-price rows across 2,694 contracts were compared field-for-field with their generated public and built partitions. Chromium assertions passed for first/next/last pages, exclusions across pages, full-result exports, filter/sort reset, failed-load retry, contract caching, Source Review, corrected filter validation, and navigation during a delayed request. No application page errors were observed.

The initial DOM test run timed out during worker startup. During merge preparation, a worktree-local installation from the lockfile and two Vitest workers allowed all 489 tests in 33 files to pass, including the renderer tests. Narrow-viewport inspection confirmed that pagination controls wrap and the existing horizontally scrolling table remains usable.
