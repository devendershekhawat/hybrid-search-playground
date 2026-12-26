/**
 * A pretend embedding model and an in-memory Postgres, so tests need neither Ollama nor Docker.
 */
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { Embedder } from "../server/embedder.ts";
import type { Sql } from "../server/store.ts";

/** Each dimension is one topic; a text points along the topics its words belong to. */
const TOPICS = [
  ["hungry", "eat", "dinner", "starving"],
  ["rain", "weather", "sunny"],
  ["books", "reads", "library"],
];

function toVector(text: string): number[] {
  const words = text.toLowerCase().split(/\W+/);
  // A little of every topic, because a zero vector has no direction.
  return TOPICS.map((topic) => (topic.some((word) => words.includes(word)) ? 1 : 0.01));
}

export const fakeEmbedder: Embedder = {
  model: "fake",
  dimensions: TOPICS.length,
  embed: async (texts) => texts.map(toVector),
  embedQuery: async (query) => toVector(query),
};

export async function createTestSql(): Promise<Sql & { close(): Promise<void> }> {
  const db = new PGlite({ extensions: { vector } });
  const wrap = (client: PGlite | Transaction): Sql => ({
    query: async <Row>(text: string, params?: unknown[]) => (await client.query<Row>(text, params)).rows,
    transaction: (work) => (client instanceof PGlite ? db.transaction((tx) => work(wrap(tx))) : work(wrap(client))),
  });
  return { ...wrap(db), close: () => db.close() };
}

export const SENTENCES = [
  "I am hungry.",
  "Let's eat dinner.",
  "It will rain tomorrow.",
  "The weather is nice.",
  "He reads books.",
];
