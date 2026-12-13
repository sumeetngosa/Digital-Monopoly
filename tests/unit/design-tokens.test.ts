import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

// §13's token table, exactly as written there. If the table gains a token this
// list is the one place that has to learn about it.
const TOKENS = [
  "--unit-body",
  "--unit-panel",
  "--unit-edge",
  "--lcd-bg",
  "--lcd-digit",
  "--lcd-dim",
  "--lcd-alert",
  "--pay-in",
  "--pay-bank",
  "--pay-player",
  "--text",
  "--text-dim",
];

const TOKENS_FILE = join("app", "globals.css");
const SCANNED_DIRECTORIES = ["app", "components", "lib"];

const HEX = /#[0-9a-fA-F]{3,8}\b/;

function sourceFiles(directory: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|css)$/.test(entry) ? [path] : [];
  });
}

describe("§13's tokens", () => {
  const css = readFileSync(join(process.cwd(), TOKENS_FILE), "utf8");

  it("are defined exactly once each, in app/globals.css", () => {
    const counts = TOKENS.map((token) => {
      // A definition is the token followed by a colon. `var(--unit-body)` is a
      // reference, and the shadcn aliases are different properties entirely.
      const definitions = css.match(new RegExp(`${token}\\s*:`, "g")) ?? [];
      return { token, definitions: definitions.length };
    });

    expect(counts.filter((entry) => entry.definitions !== 1)).toEqual([]);
  });

  it("are the only colours in the project: no hex outside app/globals.css", () => {
    const offenders = SCANNED_DIRECTORIES.flatMap((directory) =>
      sourceFiles(join(process.cwd(), directory)),
    )
      .filter((path) => !path.endsWith(TOKENS_FILE))
      .filter((path) => HEX.test(readFileSync(path, "utf8")))
      .map((path) => path.split(sep).slice(-3).join("/"));

    expect(offenders).toEqual([]);
  });
});
