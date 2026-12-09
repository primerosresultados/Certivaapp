/** Lowercase, strip accents and RUT punctuation so "jose" finds "José" and "12345678" finds "12.345.678-9". */
export function normalizeSearch(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[.\-\s]/g, "");
}

/** True when any of the fields contains the (already normalized) query. */
export function matchesSearch(query: string, ...fields: (string | null | undefined)[]): boolean {
  if (!query) return true;
  return fields.some((f) => normalizeSearch(f).includes(query));
}

/** How many rows a client-side list renders before "Mostrar más". */
export const LIST_PAGE_SIZE = 100;
