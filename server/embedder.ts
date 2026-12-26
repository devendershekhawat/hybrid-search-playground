/**
 * Turns text into vectors with a local model in Ollama.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { embed, embedMany } from "ai";
import type { Config } from "./config.ts";

/** Qwen3-Embedding finds more when a search says what it is for. What is searched gets no prefix. */
const QUERY_PREFIX = "Instruct: Given a search query, retrieve sentences that match it\nQuery:";

export type Embedder = {
  model: string;
  dimensions: number;
  /** One vector per sentence, in order. */
  embed(texts: string[]): Promise<number[][]>;
  /** The vector to search with, which differs from the one `embed` gives for the same words. */
  embedQuery(query: string): Promise<number[]>;
};

export function createOllamaEmbedder({ ollamaBaseURL, model, dimensions }: Config): Embedder {
  const ollama = createOpenAICompatible({ name: "ollama", baseURL: ollamaBaseURL });
  const shared = { model: ollama.embeddingModel(model), providerOptions: { ollama: { dimensions } }, maxRetries: 0 };
  return {
    model,
    dimensions,
    async embed(texts) {
      return (await embedMany({ ...shared, values: texts })).embeddings;
    },
    async embedQuery(query) {
      return (await embed({ ...shared, value: QUERY_PREFIX + query })).embedding;
    },
  };
}
