import { describe, expect, it } from "vitest";
import { loadSentences, pick } from "../server/sentences.ts";

describe("sentences", () => {
  it("loads the 1,000 Tatoeba sentences, one a line", async () => {
    const sentences = await loadSentences();
    expect(sentences).toHaveLength(1000);
    expect(new Set(sentences).size).toBe(1000);
    expect(sentences[0]).toBe("In the beginning God created the heaven and the earth.");
  });

  it("picks different items, at most as many as there are", () => {
    const items = [1, 2, 3, 4, 5];
    const picked = pick(items, 3);
    expect(picked).toHaveLength(3);
    expect(new Set(picked).size).toBe(3);
    expect(picked.every((item) => items.includes(item))).toBe(true);
    expect(pick(items, 10).sort()).toEqual(items);
    expect(items).toEqual([1, 2, 3, 4, 5]);
  });
});
