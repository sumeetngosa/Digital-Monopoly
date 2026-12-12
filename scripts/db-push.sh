#!/usr/bin/env bash
#
# Apply pending migrations from supabase/migrations to a Supabase project.
#
#   scripts/db-push.sh <project-ref>
#
# Called by .github/workflows/ci.yml with the staging project ref. A script rather
# than an npm script, so package.json stays Lane A's file.
#
# SUPABASE_ACCESS_TOKEN must be set. No database password is needed or accepted:
# with no --password the CLI mints a temporary login role over the pooler, so no
# password secret exists to leak (§9 rule 19, §11).
#
# The Supabase CLI version is pinned in the CI workflow. Use the same version
# locally, because the key names in supabase/config.toml are tied to it.

set -euo pipefail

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

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "SUPABASE_ACCESS_TOKEN is not set" >&2
  exit 1
fi

SUPABASE_ACCESS_TOKEN="$(printf '%s' "$SUPABASE_ACCESS_TOKEN" | tr -d '[:space:]')"
export SUPABASE_ACCESS_TOKEN

# --yes: in a non-interactive runner the CLI would otherwise stop at its
# confirmation prompt for hosted changes and the job would hang.
exec supabase db push --remote="$target_ref" --yes
