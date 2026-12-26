import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../server/api.ts";
import { createTestSql, fakeEmbedder, SENTENCES } from "./fake.ts";

let sql: Awaited<ReturnType<typeof createTestSql>>;
let server: Server;
let base: string;

// Starting PGlite is most of a test's time, so the file shares one and empties it before each test.
beforeAll(async () => {
  sql = await createTestSql();
});

afterAll(async () => {
  await sql.close();
});

beforeEach(async () => {
  await sql.query("DROP TABLE IF EXISTS sentences");
  const handle = createApi({ sql, embedder: fakeEmbedder, sentences: SENTENCES });
  server = createServer((request, response) => {
    void handle(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(base + path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe("api", () => {
  it("says the table is empty before a seed, and refuses to search it", async () => {
    expect(await call("/api/status")).toEqual({
      status: 200,
      body: { sentences: null, yours: 0, model: "fake", available: 5 },
    });
    expect(await call("/api/search?q=rain")).toEqual({ status: 409, body: { error: "Seed the table first." } });
  });

  it("seeds as many random sentences as asked, then searches them", async () => {
    expect(await call("/api/seed?count=3", "POST")).toMatchObject({ status: 200, body: { sentences: 3 } });
    expect((await call("/api/status")).body.sentences).toBe(3);
    const { status, body } = await call("/api/search?q=weather");
    expect(status).toBe(200);
    expect(body.words).toEqual(["weather"]);
  });

  it("refuses a count it can't seed, and an empty search", async () => {
    expect(await call("/api/seed?count=6", "POST")).toEqual({
      status: 400,
      body: { error: "Seed between 1 and 5 sentences." },
    });
    await call("/api/seed", "POST");
    expect((await call("/api/search?q=%20")).status).toBe(400);
  });

  it("adds your own sentences, one a line, and refuses what it can't add", async () => {
    expect(await call("/api/sentences", "POST", { text: "I am happy.\n\n  I am not happy.  \nI am happy." })).toMatchObject({
      status: 200,
      body: { added: 2 },
    });
    expect((await call("/api/status")).body).toMatchObject({ sentences: 2, yours: 2 });
    expect((await call("/api/sentences", "POST", { text: " \n " })).status).toBe(400);
    expect((await call("/api/sentences", "POST", { text: "x".repeat(501) })).status).toBe(400);
    expect((await call("/api/sentences", "POST", { lines: [] })).status).toBe(400);
  });

  it("leaves other paths to the next handler", async () => {
    expect((await fetch(`${base}/index.html`)).status).toBe(404);
  });
});
