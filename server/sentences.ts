/**
 * The sentences to seed from: data/sentences.txt, from Tatoeba (see data/LICENSE.txt).
 */
import { readFile } from "node:fs/promises";

export const SENTENCES_FILE = new URL("../data/sentences.txt", import.meta.url);

/** One sentence a line. */
export async function loadSentences(file: URL = SENTENCES_FILE): Promise<string[]> {
  const text = await readFile(file, "utf8");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** `count` different items picked at random, by a partial Fisher-Yates shuffle. */
export function pick<T>(items: readonly T[], count: number, random: () => number = Math.random): T[] {
  const copy = [...items];
  const wanted = Math.min(count, copy.length);
  for (let index = 0; index < wanted; index++) {
    const other = index + Math.floor(random() * (copy.length - index));
    [copy[index], copy[other]] = [copy[other] as T, copy[index] as T];
  }
  return copy.slice(0, wanted);
}
