import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadSentences } from "../server/sentences.ts";
import { add, clearSeeded, count, RRF_K, search, seed } from "../server/store.ts";
import { createTestSql, fakeEmbedder, SENTENCES } from "./fake.ts";

let sql: Awaited<ReturnType<typeof createTestSql>>;

// Starting PGlite is most of a test's time, so the file shares one and empties it before each test.
beforeAll(async () => {
  sql = await createTestSql();
});

beforeEach(async () => {
  await sql.query("DROP TABLE IF EXISTS sentences");
});

afterAll(async () => {
  await sql.close();
});

describe("seed", () => {
  it("fills the table and builds both indexes", async () => {
    expect(await count(sql)).toEqual({ sentences: null, yours: 0 });
    const result = await seed(sql, fakeEmbedder, SENTENCES);
    expect(result.sentences).toBe(5);
    expect(await count(sql)).toEqual({ sentences: 5, yours: 0 });
    const indexes = await sql.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE tablename = 'sentences' ORDER BY indexname",
    );
    expect(indexes.map(({ indexdef }) => indexdef)).toEqual([
      expect.stringContaining("sentences_meaning_idx ON public.sentences USING hnsw (embedding vector_cosine_ops)"),
      expect.stringContaining("sentences_pkey"),
      expect.stringContaining(
        "sentences_words_idx ON public.sentences USING gin (to_tsvector('simple'::regconfig, text))",
      ),
    ]);
  });

  it("replaces what was seeded, and keeps the sentences you added", async () => {
    await seed(sql, fakeEmbedder, SENTENCES);
    await add(sql, fakeEmbedder, ["My own sentence."]);
    await seed(sql, fakeEmbedder, SENTENCES.slice(0, 2));
    expect(await count(sql)).toEqual({ sentences: 3, yours: 1 });
  });
});

describe("clearSeeded", () => {
  it("removes the seeded sentences and keeps yours, which a search still finds", async () => {
    await seed(sql, fakeEmbedder, SENTENCES);
    await add(sql, fakeEmbedder, ["I am happy."]);
    expect(await clearSeeded(sql)).toEqual({ cleared: 5 });
    expect(await count(sql)).toEqual({ sentences: 1, yours: 1 });
    const { hits } = await search(sql, fakeEmbedder, "happy");
    expect(hits.map(({ text, yours }) => [text, yours])).toEqual([["I am happy.", true]]);
  });

  it("does nothing before there is a table", async () => {
    expect(await clearSeeded(sql)).toEqual({ cleared: 0 });
  });
});

describe("add", () => {
  it("makes the table and its indexes if nothing was seeded, and is searchable at once", async () => {
    await add(sql, fakeEmbedder, ["I am happy.", "I am not happy."]);
    expect(await count(sql)).toEqual({ sentences: 2, yours: 2 });
    const { hits } = await search(sql, fakeEmbedder, "happy");
    expect(hits.map(({ yours, words }) => [yours, words?.rank])).toEqual([
      [true, expect.any(Number)],
      [true, expect.any(Number)],
    ]);
  });

  it("can't tell 'not happy' from 'happy' by words, as 'not' is a stop word", async () => {
    await add(sql, fakeEmbedder, ["I am happy.", "I am not happy."]);
    const { words, hits } = await search(sql, fakeEmbedder, "not happy");
    expect(words).toEqual(["happy"]);
    expect(hits.map(({ words: found }) => found?.score)).toEqual([hits[0]?.words?.score, hits[0]?.words?.score]);
  });
});

describe("search", () => {
  beforeEach(async () => {
    await seed(sql, fakeEmbedder, SENTENCES);
  });

  it("finds by words, leaving out words like 'the'", async () => {
    const result = await search(sql, fakeEmbedder, "the weather");
    expect(result.words).toEqual(["weather"]);
    const [best] = result.hits;
    expect(best).toMatchObject({ text: "The weather is nice.", words: { rank: 1 } });
    // The rain sentence is just as near in meaning to the fake model, so either may be first there.
    expect(best?.meaning?.rank).toBeLessThanOrEqual(2);
    // Only that sentence has the word, so every other hit came from meaning alone.
    expect(result.hits.slice(1).every((hit) => hit.words === null)).toBe(true);
  });

  it("finds by meaning when no word matches", async () => {
    const result = await search(sql, fakeEmbedder, "starving");
    expect(result.hits.every((hit) => hit.words === null)).toBe(true);
    expect(result.hits.slice(0, 2).map(({ text }) => text)).toEqual(["I am hungry.", "Let's eat dinner."]);
    expect(result.hits[0]?.meaning?.similarity).toBeCloseTo(1, 3);
  });

  it("scores each hit 1 / (60 + rank) for each search that found it, best first", async () => {
    const result = await search(sql, fakeEmbedder, "rain books");
    expect(result.hits.slice(0, 2).map(({ text }) => text)).toEqual(
      expect.arrayContaining(["It will rain tomorrow.", "He reads books."]),
    );
    for (const { words, meaning, rrf } of result.hits) {
      const expected = [words, meaning].reduce((sum, leg) => sum + (leg ? 1 / (RRF_K + leg.rank) : 0), 0);
      expect(rrf).toBeCloseTo(expected, 10);
    }
    const scores = result.hits.map(({ rrf }) => rrf);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("weighs each search, and drops what only a search weighed at 0 found", async () => {
    const wordsOnly = await search(sql, fakeEmbedder, "weather", { words: 2, meaning: 0 });
    expect(wordsOnly.hits.map(({ text }) => text)).toEqual(["The weather is nice."]);
    expect(wordsOnly.hits[0]?.rrf).toBeCloseTo(2 / (RRF_K + 1), 10);
    const meaningOnly = await search(sql, fakeEmbedder, "weather", { words: 0, meaning: 2 });
    expect(meaningOnly.hits).toHaveLength(SENTENCES.length);
    for (const { meaning, rrf } of meaningOnly.hits) expect(rrf).toBeCloseTo(2 / (RRF_K + (meaning?.rank ?? 0)), 10);
  });

  it("finds every seeded sentence with a word when only words count", async () => {
    await seed(sql, fakeEmbedder, await loadSentences());
    const { hits } = await search(sql, fakeEmbedder, "happy", { words: 2, meaning: 0 });
    expect(hits.map(({ text }) => text).sort()).toEqual([
      "Happy birthday, Muiriel!",
      "I am not happy.",
      "I'm not happy.",
      "If you could come, I'd be really happy.",
    ]);
    expect(hits.every((hit) => hit.words !== null)).toBe(true);
  });

  it("ranks the words of a search by how often they appear", async () => {
    await seed(sql, fakeEmbedder, ["rain", "rain rain and more rain", "no match here"]);
    const { hits } = await search(sql, fakeEmbedder, "rain");
    const byWordRank = Object.fromEntries(hits.map(({ text, words }) => [text, words?.rank ?? null]));
    expect(byWordRank).toEqual({ "rain rain and more rain": 1, rain: 2, "no match here": null });
  });
});
