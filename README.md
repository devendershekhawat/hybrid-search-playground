# Hybrid search playground

Search for **"not happy"** in a table that holds "I am happy." and "I am not happy.", and see what comes back.

Search by words drops "not": it is a stop word, a word so common that full-text search throws it away. So both
sentences match on "happy", with the same score. Search by meaning doesn't drop it, but the two sentences share almost
every word and their topic, so an embedding model puts them close together, and which one wins can be a coin toss.
Neither kind of search reads the sentence the way you do.

This playground lets you watch that happen. It runs both searches on the same Postgres table, merges them the way
production systems do, and shows you every number behind each result: where words ranked it, where meaning ranked
it, and the merged score. A slider lets you lean the merge toward words or toward meaning, and the order changes as
you drag it.

## What hybrid search is

There are two ways to find a sentence that answers a query.

- **By words** (full-text search): find the sentences that contain the query's words. Fast and exact: a name, a
  code, a rare word is found every time. But "starving" never finds "I am hungry".
- **By meaning** (vector search): an embedding model turns each sentence into a list of numbers (a vector) so that
  sentences that mean similar things get vectors that point the same way. "starving" finds "I am hungry". But exact
  words are fuzzy to it, and a rare name can be lost.

Hybrid search runs both and merges the results, so each covers the other's blind spot.

## How the results are merged: Reciprocal Rank Fusion

The two searches score in units that can't be compared: full-text search gives `ts_rank` (0.06, 0.09…), vector search
gives cosine similarity (0.41, 0.73…). So the merge ignores the scores and uses only the **rank**: each list gives a
sentence

```
1 / (60 + rank)
```

and the sums decide. A sentence first in both lists scores 1/61 + 1/61 = 0.0328. One first by words and missing from
meaning scores 1/61 = 0.0164, so it loses to one that is fourth in both (2/64 = 0.0313). Being found by both searches
counts for a lot. The 60 (called k) keeps a first place from counting too much over a tenth.

The slider multiplies each list's share by a weight before the sum: words ×2 and meaning ×0 at one end, the other way
round at the other end, and ×1 each in the middle, which is plain RRF.

## Run it

You need [Node.js](https://nodejs.org) 22.18 or later, [pnpm](https://pnpm.io), Docker
([OrbStack](https://orbstack.dev) or [Docker Desktop](https://www.docker.com) on a Mac) and
[Ollama](https://ollama.com). Everything runs on your machine; no API key is needed.

```bash
ollama pull qwen3-embedding:0.6b   # the embedding model, about 600 MB, once
pnpm install
pnpm start                         # starts Postgres in Docker, then the app
```

Open http://localhost:3100, press **Seed**, and search. Then add your own sentences in the box, one a line (try
"I am happy." and "I am not happy."), and search for them: they are searchable as soon as they are added. **Clear seeded** removes the seeded sentences and
keeps yours, so you can search only your own.

To use another Postgres or model, copy `.env.example` to `.env.local` and change it.

## How it works

One table, two indexes, one query.

- **The table** (`server/store.ts`): `sentences (id, text, embedding vector(1024), yours)`.
- **The word index**: a GIN index on `to_tsvector('simple', text)`. The `simple` configuration lowercases words and
  doesn't stem them, so it works the same in any language, but "running" doesn't match "run". A query looks for any
  of its words, minus English stop words, and ranks matches by `ts_rank`.
- **The vector index**: an HNSW index on the embeddings with `vector_cosine_ops`, from
  [pgvector](https://github.com/pgvector/pgvector). `ORDER BY embedding <=> query LIMIT 50` is the shape that lets
  Postgres use it.
- **The merge**: both searches bring their best 50, and one SQL query merges them with RRF (`HYBRID` in
  `server/store.ts`).
- **The embeddings** (`server/embedder.ts`): [Qwen3-Embedding 0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)
  in Ollama, through the [AI SDK](https://ai-sdk.dev). The query gets a short instruction in front of it, which this
  model is trained to use; the sentences don't.
- **The page** (`src/app.tsx`) is React, and Vite serves it and the small HTTP service (`server/api.ts`) on one port.

A few things worth knowing, which you can see for yourself:

- **HNSW returns at most `hnsw.ef_search` rows (40 by default).** Ask for 50 and you quietly get 40. The search sets
  `hnsw.iterative_scan = relaxed_order` so it keeps going until it has 50.
- **With 1,000 rows, Postgres may not use the vector index at all.** Reading every row is cheap at this size, so the
  planner often sorts the whole table instead, which gives exact results. Indexes start to pay off at many thousands
  of rows.
- **Seeding drops the indexes and builds them again after the load,** which is faster than updating them row by row.
  Sentences you add one at a time go into the indexes as they are inserted.

What would fix "not happy"? A **reranker**: a model that reads the query and each candidate sentence together and
scores them as a pair, so it sees the "not". It is too slow to run over a whole table, which is why systems run hybrid
search first and rerank only its top few dozen. That is a good next experiment.

## Tests

```bash
pnpm test        # in-memory Postgres (PGlite) and a pretend embedding model: no Docker or Ollama needed
pnpm typecheck
```

## Credits

The 1,000 seed sentences in `data/sentences.txt` are from the [Tatoeba](https://tatoeba.org) corpus, by its
contributors, under [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/), as selected for the
[LASER](https://github.com/facebookresearch/LASER) project's Tatoeba test set. See `data/LICENSE.txt`.
