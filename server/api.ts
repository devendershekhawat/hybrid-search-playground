/**
 * The playground's HTTP service: GET /api/status, POST /api/seed?count=, POST /api/clear (the seeded
 * sentences, not yours), POST /api/sentences (your own,
 * as JSON { "text": "one sentence a line" }) and GET /api/search?q=&meaning=.
 * Vite runs it inside its dev server (see vite.config.ts), so the page and the service share one port.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Embedder } from "./embedder.ts";
import { pick } from "./sentences.ts";
import { add, clearSeeded, count, search, seed, type Sql } from "./store.ts";
import type { Status } from "./types.ts";

/** At most this many sentences at a time, of at most this many characters each. */
export const MAX_ADDED = 100;
export const MAX_SENTENCE_CHARS = 500;

export type Api = (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;

/** Answers the requests it knows, and returns false for the rest. */
export function createApi(deps: { sql: Sql; embedder: Embedder; sentences: string[] }): Api {
  const { sql, embedder, sentences } = deps;
  // One write at a time: a seed drops and rebuilds the indexes.
  let writing = false;
  const write = async <T>(work: () => Promise<T>): Promise<T> => {
    if (writing) throw new Failure(409, "Another seed or add is still running.");
    writing = true;
    try {
      return await work();
    } finally {
      writing = false;
    }
  };

  const routes: Record<string, ((url: URL, request: IncomingMessage) => Promise<unknown>) | undefined> = {
    "GET /api/status": async (): Promise<Status> => ({
      ...(await count(sql)),
      model: embedder.model,
      available: sentences.length,
    }),
    "POST /api/seed": async (url) => {
      const wanted = Number(url.searchParams.get("count") ?? sentences.length);
      if (!Number.isInteger(wanted) || wanted < 1 || wanted > sentences.length) {
        throw new Failure(400, `Seed between 1 and ${sentences.length} sentences.`);
      }
      return write(() => seed(sql, embedder, pick(sentences, wanted)));
    },
    "POST /api/clear": async () => write(() => clearSeeded(sql)),
    "POST /api/sentences": async (_url, request) => {
      const { text } = (await readJson(request)) as { text?: unknown };
      if (typeof text !== "string") throw new Failure(400, 'Send { "text": "one sentence a line" }.');
      const lines = [...new Set(text.split("\n").map((line) => line.trim()))].filter((line) => line !== "");
      if (lines.length === 0) throw new Failure(400, "Type at least one sentence.");
      if (lines.length > MAX_ADDED) throw new Failure(400, `Add at most ${MAX_ADDED} sentences at a time.`);
      if (lines.some((line) => line.length > MAX_SENTENCE_CHARS)) {
        throw new Failure(400, `Keep each sentence under ${MAX_SENTENCE_CHARS} characters.`);
      }
      return write(() => add(sql, embedder, lines));
    },
    "GET /api/search": async (url) => {
      const query = url.searchParams.get("q")?.trim() ?? "";
      if (query === "") throw new Failure(400, "Type something to search for.");
      // From 0 (words only) to 1 (meaning only). The middle gives each search a weight of 1: plain RRF.
      const meaning = Number(url.searchParams.get("meaning") ?? 0.5);
      if (!(meaning >= 0 && meaning <= 1)) throw new Failure(400, "meaning must be between 0 and 1.");
      if ((await count(sql)).sentences === null) throw new Failure(409, "Seed the table first.");
      return search(sql, embedder, query, { words: 2 * (1 - meaning), meaning: 2 * meaning });
    },
  };

  return async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = routes[`${request.method ?? "GET"} ${url.pathname}`];
    if (!route) return false;
    try {
      send(response, 200, await route(url, request));
    } catch (error) {
      const status = error instanceof Failure ? error.status : 500;
      send(response, status, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  };
}

/** An error the page should show as it is. */
class Failure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A JSON body of up to 100 KB. */
async function readJson(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 100_000) throw new Failure(413, "That is too much text at once.");
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Failure(400, "The body isn't JSON.");
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
