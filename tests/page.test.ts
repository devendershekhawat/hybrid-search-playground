import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("index.html", () => {
  it("has the element the app mounts in, and loads the app", async () => {
    const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });
});
