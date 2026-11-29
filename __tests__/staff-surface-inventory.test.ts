import { readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect, it } from "vitest";
import { STAFF_ACCESS_ACTIONS } from "../lib/staff-access-actions";

it("lists each clinic page, print route and API handler in the authorization inventory", () => {
  const app = join(process.cwd(), "app");
  const inventory = readFileSync(join(process.cwd(), "docs", "STAFF_ACCESS_INVENTORY.md"), "utf8");
  const documented = new Set([...inventory.matchAll(/^\| \[`(\/[^\x60]*)`\]\(\.\.\/app[^\n]*?\) \|/gm)].map(row => row[1]));
  const routes: string[] = [];
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true }) as Dirent[]) {
      if (entry.isDirectory()) { visit(join(directory, entry.name)); continue; }
      const segments = relative(app, directory).split(sep);
      if (entry.name === "page.tsx" || (entry.name === "route.ts" && segments[0] === "api")) {
        routes.push("/" + segments.join("/"));
      }
    }
  }
  visit(app);
  expect(routes.filter(route => !documented.has(route))).toEqual([]);
});

it("documents a page, HTTP operation and success result for every executable action key", () => {
  const inventory = readFileSync(join(process.cwd(), "docs", "STAFF_ACCESS_INVENTORY.md"), "utf8");
  const rows = inventory.split("\n").filter(row => row.startsWith("| `"));
  const missing = STAFF_ACCESS_ACTIONS.filter(action =>
    !rows.some(row => row.startsWith("| `" + action.key + "` |") && row.includes("`" + action.page + "`")
      && /\| 20[01]/.test(row)));
  expect(missing.map(action => action.key)).toEqual([]);
});
