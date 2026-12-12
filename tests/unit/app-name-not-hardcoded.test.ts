import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/lib/app-config";

const SCANNED_DIRECTORIES = ["app", "components", "lib"];
const DEFINITION = join("lib", "app-config.ts");

function sourceFiles(directory: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    // A directory §10 names but no task has filled in yet.
    return [];
  }

  return entries.flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry) ? [path] : [];
  });
}

describe("the app's name", () => {
  it("is written in lib/app-config.ts and nowhere else in the source", () => {
    const offenders = SCANNED_DIRECTORIES.flatMap((directory) =>
      sourceFiles(join(process.cwd(), directory)),
    )
      .filter((path) => !path.endsWith(DEFINITION))
      .filter((path) => readFileSync(path, "utf8").includes(APP_NAME))
      .map((path) => path.split(sep).slice(-3).join("/"));

    expect(offenders).toEqual([]);
  });
});
