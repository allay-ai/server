import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * The layers of Feature-Action Architecture as this backend has them (see the wiki's Architecture): imports go only
 * down, application → features → agent → entities' lib → infrastructure → entities' models → shared. Features may
 * still import each other sideways until 7.1 gives each scenario its own feature, but never in a circle.
 */
const ROOT = resolve(import.meta.dir, "../src");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
};

interface Place {
  layer: string;
  rank: number;
  /** The feature or entity a file belongs to. */
  unit?: string;
}

const placeOf = (file: string): Place => {
  const [top, unit, sub] = relative(ROOT, file).split("/");
  switch (top) {
    case "index.ts":
    case "application":
      return { layer: "application", rank: 6 };
    case "features":
      return { layer: "features", rank: 5, unit };
    case "agent":
      return { layer: "agent", rank: 4 };
    case "entities":
      return sub === "lib" ? { layer: "entities/lib", rank: 3, unit } : { layer: "entities", rank: 1.5, unit };
    case "infrastructure":
      return { layer: "infrastructure", rank: 2 };
    default:
      return { layer: top, rank: 1 };
  }
};

const IMPORT = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

const edges = walk(ROOT).flatMap((file) =>
  [...readFileSync(file, "utf8").matchAll(IMPORT)].map((match) => ({ from: file, to: resolve(dirname(file), match[1]) })),
);

const name = (file: string) => relative(ROOT, file);

describe("layers", () => {
  test("no import goes up", () => {
    const up = edges.filter(({ from, to }) => placeOf(to).rank > placeOf(from).rank).map(({ from, to }) => `${name(from)} → ${name(to)}`);
    expect(up).toEqual([]);
  });

  test("no entity imports another entity", () => {
    const across = edges
      .filter(({ from, to }) => {
        const a = placeOf(from);
        const b = placeOf(to);
        return a.layer.startsWith("entities") && b.layer.startsWith("entities") && a.unit !== b.unit;
      })
      .map(({ from, to }) => `${name(from)} → ${name(to)}`);
    expect(across).toEqual([]);
  });

  test("features import each other without a circle", () => {
    const graph = new Map<string, Set<string>>();
    for (const { from, to } of edges) {
      const a = placeOf(from);
      const b = placeOf(to);
      if (a.layer === "features" && b.layer === "features" && a.unit !== b.unit) {
        graph.set(a.unit!, (graph.get(a.unit!) ?? new Set()).add(b.unit!));
      }
    }
    const circles: string[] = [];
    const walking: string[] = [];
    const done = new Set<string>();
    const visit = (unit: string) => {
      if (done.has(unit)) return;
      const at = walking.indexOf(unit);
      if (at >= 0) {
        circles.push([...walking.slice(at), unit].join(" → "));
        return;
      }
      walking.push(unit);
      for (const next of graph.get(unit) ?? []) visit(next);
      walking.pop();
      done.add(unit);
    };
    for (const unit of graph.keys()) visit(unit);
    expect(circles).toEqual([]);
  });
});
