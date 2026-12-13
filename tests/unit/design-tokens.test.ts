import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

// §13's tokens, exactly as written there: the twelve in the main table, then the
// eight player colours of §6.3 and the eight group colours of the ledger. If the document gains a token, this list is the
// one place that has to learn about it.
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
  "--player-red",
  "--player-orange",
  "--player-yellow",
  "--player-green",
  "--player-teal",
  "--player-blue",
  "--player-violet",
  "--player-pink",
  "--group-brown",
  "--group-light-blue",
  "--group-pink",
  "--group-orange",
  "--group-red",
  "--group-yellow",
  "--group-green",
  "--group-dark-blue",
];

const TOKENS_FILE = join("app", "globals.css");
const CONTRACT_FILE = join("docs", "project.md");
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

  it("hold the values §13's table gives them", () => {
    // The palette lives in two places — the contract and the stylesheet — and a
    // value changed in one of them alone is invisible until someone looks. This
    // is what caught the drift when `--lcd-dim` was lightened.
    const table = new Map<string, string>();
    for (const line of readFileSync(join(process.cwd(), CONTRACT_FILE), "utf8").split("\n")) {
      const row = line.match(/^\|\s*`(--[a-z-]+)`\s*\|\s*`(#[0-9a-fA-F]{3,8})`\s*\|/);
      if (row) table.set(row[1], row[2].toLowerCase());
    }

    const mismatches = TOKENS.map((token) => {
      const inContract = table.get(token);
      const inStylesheet = css
        .match(new RegExp(`${token}\\s*:\\s*(#[0-9a-fA-F]{3,8})`))?.[1]
        ?.toLowerCase();
      return { token, inContract, inStylesheet };
    }).filter((entry) => entry.inContract !== entry.inStylesheet);

    expect(mismatches).toEqual([]);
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
