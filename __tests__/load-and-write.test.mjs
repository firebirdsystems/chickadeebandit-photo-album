/**
 * A load can take many requests, and a member can save in the middle of one.
 * These run the page's own code, cut from index.html, against a hub that
 * answers when the test says so.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { makeRowReader, sortByDate } from "../src/logic.js";

const src = readFileSync(new URL("../src/index.html", import.meta.url), "utf8");
const cut = (from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`not found in index.html: ${a < 0 ? from : to}`);
  return src.slice(a, b);
};

const code = cut("    let writes = 0;", "    const files") + cut("    const readPhotos", "    /* Synchronous on purpose");

function page(hubDb) {
  return new Function("hubDb", "makeRowReader", "sortByDate", `
    let albums = [], allPhotos = [];
    ${code}
    return { db, loadData, ids: () => allPhotos.map((p) => p.id), albums: () => albums.map((a) => a.id) };
  `)(hubDb, makeRowReader, sortByDate);
}

describe("saving a photo while the library loads", () => {
  for (const lost of [false, true]) {
    it(`is not undone by rows read before it${lost ? ", even when its answer was lost" : ""}`, async () => {
      const table = [{ id: "p1", uploaded_at: "2026-01-01" }];
      let during = null, p;
      p = page(async (sql) => {
        if (/^INSERT/.test(sql)) {
          table.push({ id: "p2", uploaded_at: "2026-01-02" });
          if (lost) throw new Error("no answer");
          return { changed: 1 };
        }
        if (!sql.includes("__photos")) return { rows: [] };
        const rows = [...table];
        if (during) { const run = during; during = null; await run(); }
        return { rows };
      });
      during = () => p.db("INSERT INTO app_photo_album__photos (id) VALUES (?)", ["p2"]).catch(() => {});
      await p.loadData();
      expect(p.ids()).toEqual(["p2", "p1"]);
    });
  }
});

it("opens with more albums than one read returns, newest first", async () => {
  const table = Array.from({ length: 2_500 }, (_, i) => ({ id: `a${String(i).padStart(4, "0")}`, created_at: String(1_000 + i) }));
  const p = page(async (sql, params = []) => {
    if (!sql.includes("__albums")) return { rows: [] };
    if (!params.length) throw Object.assign(new Error("too many rows"), { status: 413 });
    return { rows: table.filter((a) => a.id > params[0]).slice(0, params[1]) };
  });
  await p.loadData();
  expect(p.albums()).toEqual(table.map((a) => a.id).reverse());
});
