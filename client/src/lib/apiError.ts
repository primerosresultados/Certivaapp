/** Turn "400: {\"message\":\"...\"}" errors from apiRequest into the readable message. */
export function apiErrorMessage(error: unknown, fallback = "Ocurrió un error"): string {
  if (!(error instanceof Error)) return fallback;
  const match = error.message.match(/^\d{3}: ([\s\S]*)$/);
  if (!match) return error.message || fallback;
  try {
    const parsed = JSON.parse(match[1]);
    return parsed?.message || fallback;
  } catch {
    return match[1] || fallback;
  }
}
