export const EVIDENCE_PAGE_SIZE = 100;

export function getEvidencePage(totalRows: number, requestedPage: number): {
  page: number;
  pageCount: number;
  start: number;
  end: number;
} {
  const pageCount = Math.max(1, Math.ceil(totalRows / EVIDENCE_PAGE_SIZE));
  const page = Math.max(0, Math.min(
    pageCount - 1,
    Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0
  ));
  const start = page * EVIDENCE_PAGE_SIZE;
  return { page, pageCount, start, end: Math.min(totalRows, start + EVIDENCE_PAGE_SIZE) };
}
