import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * `scripts/db-push.sh` tells three cases apart before it pushes, and only one of
 * them is a push. CI cannot exercise the other two: a normal pull request is
 * neither behind staging nor diverged from it, so the branches that matter here
 * would only ever run in production — which is exactly when nobody wants to find
 * out. They are pinned here instead.
 *
 * The Supabase CLI is stubbed and never reached for real: this file must not be
 * able to apply anything to staging, in any environment. The stub answers `link`
 * and `migration list`, and records whether `db push` was reached.
 *
 * The fixtures are `migration list --output-format json` exactly as the pinned
 * CLI (3.6.0) writes it, captured from a local stack: a version missing on one
 * side is an empty string on that side, never null and never absent.
 */

const STAGING_REF = "lehwuuqzlwqnhtyugboc";
const SCRIPT = join(process.cwd(), "scripts", "db-push.sh");

const BOTH = { local: "20261212135723", remote: "20261212135723", time: "2026-12-12 13:57:23" };
const WE_LACK = { local: "", remote: "20261213070000", time: "2026-12-13 07:00:00" };
const WE_LACK_TOO = { local: "", remote: "20261213070100", time: "2026-12-13 07:01:00" };
const OURS_ALONE = { local: "20261213080000", remote: "", time: "2026-12-13 08:00:00" };

const history = (...migrations: object[]) =>
  JSON.stringify({ migrations, message: "Migrations listed" });

const STATES = {
  /** Staging holds versions we do not, and we hold none of our own. */
  behind: history(BOTH, WE_LACK, WE_LACK_TOO),
  /** We hold a version staging has never seen, and are missing none of its. */
  apply: history(BOTH, OURS_ALONE),
  /** Both at once: ours would be applied on top of a schema we cannot see. */
  diverged: history(BOTH, WE_LACK, WE_LACK_TOO, OURS_ALONE),
  /** The ordinary case: the two histories agree. */
  equal: history(BOTH),
};

let sandbox: string;
let stubPath: string;

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), "migration-state-"));
  const stub = join(sandbox, "supabase");
  writeFileSync(
    stub,
    [
      "#!/usr/bin/env bash",
      'case "$1" in',
      "  link) exit 0 ;;",
      '  migration) cat "$FAKE_HISTORY"; exit 0 ;;',
      '  db) echo "PUSH REACHED"; exit 0 ;;',
      '  *) echo "unexpected: $*" >&2; exit 9 ;;',
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(stub, 0o755);
  stubPath = sandbox;
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function run(state: keyof typeof STATES, ref: string = STAGING_REF) {
  const fixture = join(sandbox, `${state}.json`);
  writeFileSync(fixture, STATES[state]);

  try {
    const stdout = execFileSync("bash", [SCRIPT, ref], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${stubPath}:${process.env.PATH ?? ""}`,
        FAKE_HISTORY: fixture,
        SUPABASE_ACCESS_TOKEN: "stub-token",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

describe("db-push.sh, before it pushes", () => {
  it("passes when the branch is behind staging, naming what it does not carry", () => {
    const { status, stdout } = run("behind");

    expect(status).toBe(0);
    expect(stdout).toContain("behind staging");
    expect(stdout).toContain(WE_LACK.remote);
    expect(stdout).toContain(WE_LACK_TOO.remote);
    // Behind means there is nothing of ours to apply, so nothing is applied.
    expect(stdout).not.toContain("PUSH REACHED");
  });

  it("pushes when the branch carries versions staging has not seen", () => {
    const { status, stdout } = run("apply");

    expect(status).toBe(0);
    expect(stdout).toContain("PUSH REACHED");
  });

  it("refuses when the branch is both behind and ahead, naming both sides", () => {
    const { status, stderr } = run("diverged");

    expect(status).toBe(1);
    expect(stderr).toContain("diverged");
    expect(stderr).toContain(WE_LACK.remote);
    expect(stderr).toContain(OURS_ALONE.local);
    // The refusal must come before any push, not after one.
    expect(stderr).not.toContain("PUSH REACHED");
  });

  it("pushes when the two histories agree, which applies nothing", () => {
    const { status, stdout } = run("equal");

    expect(status).toBe(0);
    expect(stdout).toContain("PUSH REACHED");
  });

  it("still refuses any project that is not staging", () => {
    const { status, stdout, stderr } = run("equal", "someotherprojectref");

    expect(status).toBe(1);
    expect(stderr).toContain("refusing to push");
    // The guard runs before the history is read, so nothing is pushed at all.
    expect(stdout).not.toContain("PUSH REACHED");
  });
});
