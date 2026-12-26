/** Calls to the playground's service. */
import type { AddResult, SearchResult, SeedResult, Status } from "../server/types.ts";

export const getStatus = (): Promise<Status> => call("/api/status");

export const seed = (count: number): Promise<SeedResult> => call(`/api/seed?count=${count}`, { method: "POST" });

/** Deletes the seeded sentences and keeps yours. */
export const clearSeeded = (): Promise<{ cleared: number }> => call("/api/clear", { method: "POST" });

/** Your own sentences, one a line. */
export const addSentences = (text: string): Promise<AddResult> =>
  call("/api/sentences", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });

/** `meaning` runs from 0 (words only) to 1 (meaning only). */
export const search = (query: string, meaning: number, signal: AbortSignal): Promise<SearchResult> =>
  call(`/api/search?q=${encodeURIComponent(query)}&meaning=${meaning}`, { signal });

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json()) as T | { error: string };
  if (!response.ok) throw new Error((body as { error: string }).error);
  return body as T;
}
