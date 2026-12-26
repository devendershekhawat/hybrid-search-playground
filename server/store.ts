/**
 * The playground's one table, and the two searches over it: a GIN index on the 'simple' words of each
 * sentence, and an HNSW index on its vector.
 */
import type { Embedder } from "./embedder.ts";
import type { AddResult, Hit, SearchResult, SeedResult } from "./types.ts";

/** Just enough of a Postgres client: `pg`'s pool in the app, PGlite in tests. */
export type Sql = {
  query<Row>(text: string, params?: unknown[]): Promise<Row[]>;
  /** Runs `work` in one transaction, so that `SET LOCAL` holds for it. */
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
};

/** How many sentences each search brings to the merge. */
export const CANDIDATES = 50;

/** Reciprocal Rank Fusion's usual constant. The larger, the less a first place counts. */
export const RRF_K = 60;

/** How many merged results to show. */
const SHOWN = 20;

/** The words of a query to look for: each one, except English words that say nothing, like "the" (and "not"). */
const QUERY_WORDS = `
  SELECT word FROM unnest(tsvector_to_array(to_tsvector('simple', $1))) AS word
   WHERE ts_lexize('english_stem', word) <> '{}'`;

/** Sentences with any word of the query, as id, rank and ts_rank. Asking for every word would find little. */
const BY_WORDS = `
  SELECT id, 'words' AS leg, row_number() OVER (ORDER BY score DESC, id) AS rank, score
    FROM (SELECT id, ts_rank(to_tsvector('simple', text), any_word) AS score
            FROM sentences,
                 (SELECT coalesce(string_agg(quote_literal(word), ' | '), '')::tsquery AS any_word
                    FROM (${QUERY_WORDS}) AS words) AS q
           WHERE to_tsvector('simple', text) @@ any_word
           ORDER BY score DESC, id
           LIMIT ${CANDIDATES}) AS found`;

/** The sentences nearest in meaning, as id, rank and similarity. Ordering by `<=>` is what lets the HNSW index answer. */
const BY_MEANING = `
  SELECT id, 'meaning' AS leg, row_number() OVER (ORDER BY distance) AS rank, 1 - distance AS score
    FROM (SELECT id, embedding <=> $2::vector AS distance
            FROM sentences
           ORDER BY distance
           LIMIT ${CANDIDATES}) AS found`;

/**
 * Both searches and their merge, in one query: each search ranks
 * sentences on its own, and each sentence scores 1 / (60 + rank) in every list it is in. The sums decide,
 * so ts_rank and cosine similarity never need to be on one scale. Here each list's share is first multiplied
 * by its weight ($3 for words, $4 for meaning); at 1 and 1 it is plain RRF.
 */
const HYBRID = `
  SELECT id, text, yours,
         min(rank) FILTER (WHERE leg = 'words')::integer AS word_rank,
         min(score) FILTER (WHERE leg = 'words') AS word_score,
         min(rank) FILTER (WHERE leg = 'meaning')::integer AS meaning_rank,
         min(score) FILTER (WHERE leg = 'meaning') AS similarity,
         sum(CASE leg WHEN 'words' THEN $3::float8 ELSE $4::float8 END / (${RRF_K} + rank)) AS rrf
    FROM (${BY_WORDS} UNION ALL ${BY_MEANING}) AS found (id, leg, rank, score)
    JOIN sentences USING (id)
   GROUP BY id, text, yours
  HAVING sum(CASE leg WHEN 'words' THEN $3::float8 ELSE $4::float8 END) > 0
   ORDER BY rrf DESC, id
   LIMIT ${SHOWN}`;

type HybridRow = {
  id: number;
  text: string;
  yours: boolean;
  word_rank: number | null;
  word_score: number | null;
  meaning_rank: number | null;
  similarity: number | null;
  rrf: number;
};

/**
 * Replaces the seeded sentences with these, and keeps the ones you added. The indexes are dropped and
 * built again after the load, which is faster than keeping them up to date row by row.
 */
export async function seed(sql: Sql, embedder: Embedder, sentences: string[]): Promise<SeedResult> {
  let started = performance.now();
  const vectors = await embedder.embed(sentences);
  const embedMs = elapsed(started);

  started = performance.now();
  await ensureTable(sql, embedder.dimensions);
  await sql.query("DROP INDEX IF EXISTS sentences_words_idx, sentences_meaning_idx");
  await sql.query("DELETE FROM sentences WHERE NOT yours");
  await insert(sql, sentences, vectors, false);
  const insertMs = elapsed(started);

  started = performance.now();
  await createIndexes(sql);
  await sql.query("ANALYZE sentences");
  return { sentences: sentences.length, embedMs, insertMs, indexMs: elapsed(started) };
}

/** Deletes the seeded sentences and keeps the ones you added. Their index entries go with them. */
export async function clearSeeded(sql: Sql): Promise<{ cleared: number }> {
  if ((await count(sql)).sentences === null) return { cleared: 0 };
  const deleted = await sql.query<{ id: number }>("DELETE FROM sentences WHERE NOT yours RETURNING id");
  return { cleared: deleted.length };
}

/** Adds your own sentences. The indexes take them in as they are inserted, so a search finds them at once. */
export async function add(sql: Sql, embedder: Embedder, sentences: string[]): Promise<AddResult> {
  const started = performance.now();
  const vectors = await embedder.embed(sentences);
  const embedMs = elapsed(started);
  if (await ensureTable(sql, embedder.dimensions)) await createIndexes(sql);
  await insert(sql, sentences, vectors, true);
  return { added: sentences.length, embedMs };
}

/** How many sentences there are, and how many of them you added. `sentences` is null before the table exists. */
export async function count(sql: Sql): Promise<{ sentences: number | null; yours: number }> {
  const [table] = await sql.query<{ exists: boolean }>("SELECT to_regclass('sentences') IS NOT NULL AS exists");
  if (!table?.exists) return { sentences: null, yours: 0 };
  const [row] = await sql.query<{ sentences: number; yours: number }>(
    "SELECT count(*)::integer AS sentences, (count(*) FILTER (WHERE yours))::integer AS yours FROM sentences",
  );
  return row ?? { sentences: 0, yours: 0 };
}

/**
 * Makes the table if it isn't there, or if its vectors are another length (a new embedding model), and says
 * whether it did. A vector column has one length, and its typmod is that length.
 */
async function ensureTable(sql: Sql, dimensions: number): Promise<boolean> {
  await sql.query("CREATE EXTENSION IF NOT EXISTS vector");
  const [column] = await sql.query<{ dimensions: number }>(
    "SELECT atttypmod AS dimensions FROM pg_attribute WHERE attrelid = to_regclass('sentences') AND attname = 'embedding'",
  );
  if (column?.dimensions === dimensions) return false;
  await sql.query("DROP TABLE IF EXISTS sentences");
  await sql.query(`CREATE TABLE sentences (
    id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    text text NOT NULL,
    embedding vector(${dimensions}) NOT NULL,
    -- Added by hand, not from the seed file.
    yours boolean NOT NULL DEFAULT false
  )`);
  return true;
}

async function insert(sql: Sql, sentences: string[], vectors: number[][], yours: boolean): Promise<void> {
  // One JSON parameter for every row, which drivers send the same way. A vector's text is '[0.1,0.2,…]'.
  const rows = sentences.map((text, index) => ({ text, embedding: JSON.stringify(vectors[index]) }));
  await sql.query(
    `INSERT INTO sentences (text, embedding, yours)
     SELECT text, embedding::vector, $2 FROM jsonb_to_recordset($1::jsonb) AS row (text text, embedding text)`,
    [JSON.stringify(rows), yours],
  );
}

async function createIndexes(sql: Sql): Promise<void> {
  // A search must use the same expression, to_tsvector('simple', text), for Postgres to use this index.
  await sql.query("CREATE INDEX sentences_words_idx ON sentences USING gin (to_tsvector('simple', text))");
  await sql.query("CREATE INDEX sentences_meaning_idx ON sentences USING hnsw (embedding vector_cosine_ops)");
}

/** How much each search counts in the merge. Both at 1 is plain RRF. */
export type Weights = { words: number; meaning: number };

/** Searches by words and by meaning at once. */
export async function search(
  sql: Sql,
  embedder: Embedder,
  query: string,
  weights: Weights = { words: 1, meaning: 1 },
): Promise<SearchResult> {
  let started = performance.now();
  // Before the query, as recall does, so no connection waits on the model.
  const vector = await embedder.embedQuery(query);
  const embedMs = elapsed(started);

  started = performance.now();
  const [words, rows] = await sql.transaction(async (tx) => {
    // HNSW stops at hnsw.ef_search rows (40 by default). This lets it go on until it has all 50.
    await tx.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    return [
      await tx.query<{ word: string }>(QUERY_WORDS, [query]),
      await tx.query<HybridRow>(HYBRID, [query, JSON.stringify(vector), weights.words, weights.meaning]),
    ] as const;
  });
  const searchMs = elapsed(started);

  return {
    words: words.map(({ word }) => word),
    hits: rows.map(toHit),
    embedMs,
    searchMs,
  };
}

function toHit(row: HybridRow): Hit {
  return {
    id: row.id,
    text: row.text,
    yours: row.yours,
    words: row.word_rank === null ? null : { rank: row.word_rank, score: Number(row.word_score) },
    meaning: row.meaning_rank === null ? null : { rank: row.meaning_rank, similarity: Number(row.similarity) },
    rrf: row.rrf,
  };
}

function elapsed(since: number): number {
  return Math.round(performance.now() - since);
}
