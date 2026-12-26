/**
 * The playground's settings, from the environment or a .env.local file (see .env.example).
 */
export type Config = {
  databaseUrl: string;
  ollamaBaseURL: string;
  model: string;
  dimensions: number;
};

export function readConfig(env: Record<string, string | undefined>): Config {
  return {
    // The Postgres in docker-compose.yml.
    databaseUrl: env.DATABASE_URL || "postgres://playground:playground@localhost:5433/playground",
    ollamaBaseURL: env.OLLAMA_BASE_URL || "http://localhost:11434/v1",
    model: env.EMBEDDING_MODEL || "qwen3-embedding:0.6b",
    dimensions: Number(env.EMBEDDING_DIMENSIONS || 1024),
  };
}
