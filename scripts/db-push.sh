#!/usr/bin/env bash
#
# Apply this branch's pending migrations to the staging Supabase project.
#
#   scripts/db-push.sh <project-ref>
#
# Called by .github/workflows/ci.yml with the staging project ref. A script rather
# than an npm script, so package.json stays Lane A's file.
#
# This script targets the staging project and nothing else. The guard below is
# what makes that true: in Phase 6, when a production project exists, a wrong
# secret would otherwise let a pull request push migrations straight at it, and
# the CLI would not warn anyone — it labels every project's default branch
# "production", so the log reads the same either way. A production migration is
# the product owner's job, in the last phase, and needs its own path.
#
# SUPABASE_ACCESS_TOKEN must be set. No database password is needed or accepted:
# with no --password the CLI mints a temporary login role over the pooler, so no
# password secret exists to leak (§9 rule 19, §11).
#
# The Supabase CLI version is pinned in the CI workflow. Use the same version
# locally, because the key names in supabase/config.toml are tied to it.
#
# ---------------------------------------------------------------------------
# Why this is not a bare `db push`
# ---------------------------------------------------------------------------
#
# Both lanes share one staging project, so "apply this branch's migrations" is a
# question about two histories rather than a one-way push. A branch whose
# migrations staging already holds is *behind*, not wrong — but the CLI refuses
# it with `Remote migration versions not found in local migrations directory`,
# which is the same message it gives for a genuine divergence. Those two need
# opposite answers, so the state is read first and the three cases told apart:
#
#   behind    Every version this branch carries is already in staging, and
#             staging holds versions it does not. There is nothing of ours to
#             apply, and §4 lets a preview run against the schema staging has.
#             Passes, naming the versions this branch does not carry.
#   apply     This branch carries versions staging has never seen, and is
#             missing none of staging's. Push them, exactly as before.
#   diverged  Both at once. Ours would be applied on top of a schema we cannot
#             see, so this fails and asks for a rebase: guessing is worse than
#             stopping, and a rebase is the fix either way.
#
# Neither `supabase migration repair` nor `supabase db pull` is used here, and
# neither may be. Repair rewrites the shared migration table — marking another
# lane's applied migrations as reverted — and pull would write that lane's
# schema into this branch as a new migration under this branch's name. The safe
# reading of "staging is ahead" is that the branch is behind, not that the
# shared database is wrong.

set -euo pipefail

# The staging project, confirmed as the staging target by the product owner
# through the lead on 2026-12-12, after `supabase link` labelled it "production".
#
# This is not a secret and does not need to be one: the same ref is in
# NEXT_PUBLIC_SUPABASE_URL, which Next inlines into the browser bundle, so it is
# already public in every deployment. §11 names SUPABASE_PROJECT_ID as the
# variable; only its value stays in the environment.
STAGING_PROJECT_REF="lehwuuqzlwqnhtyugboc"

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <project-ref>" >&2
  exit 2
fi

# Environment variables and secrets arrive from a file or a web form and can
# carry a stray newline or space. A leading blank makes the CLI reject the ref as
# a malformed URL and the token as malformed, with an error that does not name the
# real cause. Neither value is allowed to contain whitespace, so strip it.
target_ref="$(printf '%s' "$1" | tr -d '[:space:]')"

if [ -z "$target_ref" ]; then
  echo "empty project ref" >&2
  exit 2
fi

if [ "$target_ref" != "$STAGING_PROJECT_REF" ]; then
  echo "refusing to push: the target project ref '$target_ref' is not the staging project '$STAGING_PROJECT_REF'. This script only applies migrations to staging; a production migration is the product owner's, in the last phase." >&2
  exit 1
fi

SUPABASE_ACCESS_TOKEN="$(printf '%s' "${SUPABASE_ACCESS_TOKEN:-}" | tr -d '[:space:]')"

if [ -z "$SUPABASE_ACCESS_TOKEN" ]; then
  echo "SUPABASE_ACCESS_TOKEN is not set" >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "jq is not installed; it is needed to read the migration history" >&2
  exit 1
fi

export SUPABASE_ACCESS_TOKEN

# Link first. Linking is local configuration only — it reads the project through
# the Management API and never touches the database — and it caches the project's
# pooler URL. That matters: the direct database host resolves to IPv6, and both
# GitHub's runners and many CI networks are IPv4-only, where a direct connection
# fails with "IPv6 is not supported on your current network". The pooler is IPv4.
# `link` needs no database password; the temporary login role covers that at push
# time.
supabase link --project-ref "$target_ref"

# Versions staging holds that this branch does not. Reads the JSON on stdin.
#
# `migration list` is the only command that reports both histories at once, and
# its JSON carries an empty string on whichever side a version is missing from:
# `{"local":"","remote":"20261213070000"}` is a version staging has applied and
# this branch has no file for. Its human "Target: ..." line goes to stderr, so
# stdout stays parseable.
remote_only() {
  jq -r '.migrations[] | select((.local // "") == "" and (.remote // "") != "") | .remote'
}

# Versions this branch carries that staging has never seen. Reads the JSON on stdin.
local_only() {
  jq -r '.migrations[] | select((.remote // "") == "" and (.local // "") != "") | .local'
}

# Failing to read the history fails the job. There is deliberately no fallback to
# a bare `db push`: that would restore the behaviour this exists to replace, and
# it would do it silently, on the one run where someone needed to know.
if ! history_json="$(supabase migration list --remote="$target_ref" --output-format json)"; then
  echo "could not read the migration history from staging; applying nothing" >&2
  exit 1
fi

missing_here="$(remote_only <<<"$history_json")"
ours_to_apply="$(local_only <<<"$history_json")"

if [ -n "$missing_here" ] && [ -n "$ours_to_apply" ]; then
  echo "refusing to push: this branch and staging have diverged." >&2
  echo "staging holds versions this branch does not:" >&2
  while IFS= read -r version; do printf '  %s\n' "$version" >&2; done <<<"$missing_here"
  echo "and this branch holds versions staging has never seen:" >&2
  while IFS= read -r version; do printf '  %s\n' "$version" >&2; done <<<"$ours_to_apply"
  echo "rebase this branch onto main so the two histories agree, then push again." >&2
  exit 1
fi

if [ -n "$missing_here" ]; then
  echo "this branch is behind staging: it has no migrations of its own to apply."
  echo "staging holds these versions, and this branch does not:"
  while IFS= read -r version; do printf '  %s\n' "$version"; done <<<"$missing_here"
  echo "the preview runs against the schema staging already has. Rebase onto main to carry them."
  exit 0
fi

# Either the two histories agree, or this branch has versions staging has not
# seen. Both are the ordinary push.
#
# --yes: in a non-interactive runner the CLI would otherwise stop at its
# confirmation prompt for hosted changes and the job would hang.
exec supabase db push --remote="$target_ref" --yes
