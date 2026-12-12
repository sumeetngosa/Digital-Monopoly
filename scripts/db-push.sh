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

SUPABASE_ACCESS_TOKEN="$(printf '%s' "${SUPABASE_ACCESS_TOKEN:-}" | tr -d '[:space:]')"

if [ -z "$SUPABASE_ACCESS_TOKEN" ]; then
  echo "SUPABASE_ACCESS_TOKEN is not set" >&2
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

# --yes: in a non-interactive runner the CLI would otherwise stop at its
# confirmation prompt for hosted changes and the job would hang.
exec supabase db push --remote="$target_ref" --yes
