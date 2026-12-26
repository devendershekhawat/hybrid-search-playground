import { useEffect, useState } from "react";
import type { Hit, SearchResult, Status } from "../server/types.ts";
import { addSentences, clearSeeded, getStatus, search, seed } from "./api.ts";

/** How long typing must pause before a search runs. */
const DEBOUNCE_MS = 250;

export function App() {
  const [status, setStatus] = useState<Status>();
  // Every sentence in the file by default, so a line you know is in it is in the table too.
  const [count, setCount] = useState(1000);
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState("");
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [meaning, setMeaning] = useState(0.5);
  const [result, setResult] = useState<SearchResult>();
  const [error, setError] = useState("");

  useEffect(() => {
    getStatus().then(setStatus, (cause: unknown) => {
      setError(String(cause));
    });
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "" || !status?.sentences) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(trimmed, meaning, controller.signal).then(
        (found) => {
          setResult(found);
          setError("");
        },
        (cause: unknown) => {
          if (!controller.signal.aborted) setError(String(cause));
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, meaning, status?.sentences]);

  /** Runs a seed or an add, then reads the counts again. A changed count searches again too. */
  async function write(work: () => Promise<string>) {
    setBusy(true);
    setNote("Embedding in Ollama…");
    setError("");
    try {
      setNote(await work());
      setStatus(await getStatus());
    } catch (cause) {
      setNote("");
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  const onSeed = () =>
    write(async () => {
      const done = await seed(count);
      return `Seeded ${done.sentences} sentences: embedding ${done.embedMs} ms, insert ${done.insertMs} ms, indexes ${done.indexMs} ms.`;
    });

  const onClear = () =>
    write(async () => {
      const { cleared } = await clearSeeded();
      return `Cleared ${cleared} seeded sentences. Yours are still there.`;
    });

  const onAdd = () =>
    write(async () => {
      const done = await addSentences(own);
      setOwn("");
      return `Added ${done.added} of your sentences (embedding ${done.embedMs} ms). They are searchable now.`;
    });

  const available = status?.available ?? 1000;
  return (
    <main>
      <h1>Hybrid search</h1>
      <p className="muted">
        Words (a GIN index on <code>to_tsvector(&apos;simple&apos;, text)</code>) and meaning (an HNSW index on{" "}
        {status?.model ?? "the embedding model"}&apos;s vectors), merged by Reciprocal Rank Fusion: each search gives a
        sentence 1 / (60 + rank), times that search&apos;s weight, and the sums decide.
      </p>

      <section className="seed">
        <label>
          Sentences
          <input
            type="number"
            min={1}
            max={available}
            value={count}
            onChange={(event) => {
              setCount(Number(event.target.value));
            }}
          />
        </label>
        <button type="button" disabled={busy} onClick={() => void onSeed()}>
          Seed {count} random sentences
        </button>
        <button type="button" disabled={busy || !status?.sentences} onClick={() => void onClear()}>
          Clear seeded
        </button>
        <span className="muted">
          {typeof status?.sentences === "number"
            ? `${status.sentences} in the table, ${status.yours} of them yours.`
            : "Not seeded yet."}{" "}
          {note}
        </span>
      </section>

      <section className="own">
        <textarea
          rows={3}
          placeholder={"Add your own sentences, one a line. Try:\nI am happy.\nI am not happy."}
          aria-label="Your own sentences, one a line"
          value={own}
          onChange={(event) => {
            setOwn(event.target.value);
          }}
        />
        <button type="button" disabled={busy || own.trim() === ""} onClick={() => void onAdd()}>
          Add
        </button>
      </section>

      <input
        className="search"
        type="search"
        placeholder={status?.sentences ? "Search, e.g. “not happy”, “I'm starving” or “weather”" : "Seed the table first"}
        aria-label="Search"
        disabled={!status?.sentences}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />

      <label className="weights">
        <span>Words ×{(2 * (1 - meaning)).toFixed(1)}</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={meaning}
          aria-label="Weight of meaning against words"
          onChange={(event) => {
            setMeaning(Number(event.target.value));
          }}
        />
        <span>Meaning ×{(2 * meaning).toFixed(1)}</span>
        {meaning === 0.5 ? (
          <span className="muted">Equal: plain RRF</span>
        ) : (
          <button
            type="button"
            onClick={() => {
              setMeaning(0.5);
            }}
          >
            Reset
          </button>
        )}
      </label>

      {error && <p className="error">{error}</p>}
      {result && query.trim() !== "" && <Results result={result} />}
    </main>
  );
}

function Results({ result }: { result: SearchResult }) {
  const best = result.hits[0]?.rrf ?? 1;
  return (
    <>
      <p className="muted">
        Words looked for: {result.words.length ? result.words.join(", ") : "none (all were stop words)"}. Embedding the
        query {result.embedMs} ms, both searches and the merge {result.searchMs} ms.
      </p>
      {result.hits.length === 0 && <p>No sentence in the table has these words.</p>}
      <table hidden={result.hits.length === 0}>
        <thead>
          <tr>
            <th>#</th>
            <th>Sentence</th>
            <th>Found by</th>
            <th>Words</th>
            <th>Meaning</th>
            <th>RRF</th>
          </tr>
        </thead>
        <tbody>
          {result.hits.map((hit, index) => (
            <tr key={hit.id}>
              <td>{index + 1}</td>
              <td>
                {hit.text} {hit.yours && <span className="found">yours</span>}
              </td>
              <td>
                <span className={`found ${foundBy(hit)}`}>{foundBy(hit)}</span>
              </td>
              <td>{hit.words ? <Rank rank={hit.words.rank} detail={`rank ${hit.words.score.toFixed(3)}`} /> : "—"}</td>
              <td>
                {hit.meaning ? (
                  <Rank rank={hit.meaning.rank} detail={`similarity ${hit.meaning.similarity.toFixed(3)}`} />
                ) : (
                  "—"
                )}
              </td>
              <td>
                <Score hit={hit} best={best} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** Which searches found a hit: by its words, by its meaning, or both. */
function foundBy(hit: Hit): "both" | "words" | "meaning" {
  if (hit.words && hit.meaning) return "both";
  return hit.words ? "words" : "meaning";
}

function Rank({ rank, detail }: { rank: number; detail: string }) {
  return (
    <span>
      #{rank} <span className="muted">{detail}</span>
    </span>
  );
}

function Score({ hit, best }: { hit: Hit; best: number }) {
  return (
    <span className="score">
      <span className="bar" style={{ width: `${(hit.rrf / best) * 100}%` }} />
      {hit.rrf.toFixed(4)}
    </span>
  );
}
