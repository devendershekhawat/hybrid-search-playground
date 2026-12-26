/** What the service sends the page. */

/**
 * A sentence and where each search placed it. Ranks start at 1; null means that search didn't find it.
 */
export type Hit = {
  id: number;
  text: string;
  /** You added it, rather than the seed. */
  yours: boolean;
  /** `ts_rank` over the 'simple' word index. */
  words: { rank: number; score: number } | null;
  /** 1 minus the cosine distance, from the HNSW index. */
  meaning: { rank: number; similarity: number } | null;
  /** The fused score: the sum of weight / (60 + rank) over both searches. */
  rrf: number;
};

export type Status = {
  /** Null before the first seed or added sentence. */
  sentences: number | null;
  /** How many of them you added. */
  yours: number;
  model: string;
  /** How many the seed file has. */
  available: number;
};

export type SeedResult = { sentences: number; embedMs: number; insertMs: number; indexMs: number };

export type AddResult = { added: number; embedMs: number };

export type SearchResult = {
  /** The words searched for: the query's, without English ones that say nothing, like "the". */
  words: string[];
  hits: Hit[];
  embedMs: number;
  /** Both searches and the merge, which run as one query. */
  searchMs: number;
};
