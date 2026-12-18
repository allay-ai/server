import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import en from "../admin/src/locales/panel/en.json";
import es from "../admin/src/locales/panel/es.json";
import ru from "../admin/src/locales/panel/ru.json";
import { adminPages, panelPages } from "../src/features/admin/admin.pages";

/** Every leaf key of a locale, plural forms under the word they belong to. */
const keys = (tree: object, prefix = ""): string[] =>
  Object.entries(tree).flatMap(([key, value]) => (typeof value === "object" && value ? keys(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
const words = (tree: object) => new Set(keys(tree).map((key) => key.replace(/_(zero|one|two|few|many|other)$/, "")));
const placeholders = (text: string) => [...text.matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort();
const flat = (tree: object) => {
  const out = new Map<string, string>();
  const walk = (node: object, prefix: string) => {
    for (const [key, value] of Object.entries(node)) typeof value === "object" && value ? walk(value, `${prefix}${key}.`) : out.set(`${prefix}${key}`, String(value));
  };
  walk(tree, "");
  return out;
};

describe("server panel languages (TASK-2.5)", () => {
  for (const [name, locale] of [["ru", ru], ["es", es]] as const) {
    test(`${name} has every key of en and nothing else`, () => {
      expect([...words(locale)].sort()).toEqual([...words(en)].sort());
    });

    test(`${name} keeps every placeholder`, () => {
      const theirs = flat(locale);
      const base = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, "");
      const ours = new Map([...flat(en)].map(([key, text]) => [base(key), placeholders(text)]));
      for (const [key, text] of theirs) expect({ key, found: placeholders(text) }).toEqual({ key, found: ours.get(base(key))! });
    });
  }

  test("ru has the plural forms Russian needs", () => {
    const all = keys(ru);
    for (const word of keys(en).filter((key) => key.endsWith("_other")).map((key) => key.slice(0, -"_other".length))) {
      for (const form of ["one", "few", "many", "other"]) expect(all).toContain(`${word}_${form}`);
    }
  });
});

const built = existsSync(join(import.meta.dir, "../admin/dist/index.html"));

describe.skipIf(!built)("server panel pages (TASK-2.5)", () => {
  test("/panel serves the build with its own base, the same headers as /admin", async () => {
    const page = await panelPages()(new Request("http://localhost/panel/players/p_123"));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<base href="/panel/">');
    expect(page.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(page.headers.get("Referrer-Policy")).toBe("no-referrer");
    const admin = await adminPages()(new Request("http://localhost/admin/players"));
    expect(await admin.text()).toContain('<base href="/admin/">');
  });

  test("/panel without its slash moves to it, and a missing file is a 404", async () => {
    const pages = panelPages();
    const bare = await pages(new Request("http://localhost/panel"));
    expect(bare.status).toBe(308);
    expect(bare.headers.get("Location")).toBe("panel/");
    expect((await pages(new Request("http://localhost/panel/assets/nothing.js"))).status).toBe(404);
    // A way out of the build gets the page, never the file.
    const out = await pages(new Request("http://localhost/panel/..%2F..%2F..%2Fpackage.json"));
    expect(await out.text()).toContain('<base href="/panel/">');
  });
});
