#!/usr/bin/env bash
#
# Fail if a key-shaped string is committed: §9 rule 19, "CI fails a PR that adds a
# key-shaped string".
#
#   scripts/check-secrets.sh
#
# Scans tracked files only, so build output and node_modules are not searched. It
# complements the value shapes the project actually uses rather than replacing a
# proper scanner: `git grep` is already here.

set -euo pipefail

# Every pattern is anchored to a shape a real key has, so ordinary prose does not
# trip it.
#   eyJ...      a JWT: Supabase anon and service-role keys, Clerk session tokens
#   sk_/pk_     Clerk secret and publishable keys
#   sbp_        a Supabase personal access token
#   whsec_      a Svix signing secret, as the Clerk webhook uses
#   postgres:// a connection string that carries a password inline
patterns='eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}'
patterns+='|s[bk]_(test|live)_[A-Za-z0-9]{20,}'
patterns+='|p[kb]_(test|live)_[A-Za-z0-9]{20,}'
patterns+='|sbp_[A-Za-z0-9]{40}'
patterns+='|whsec_[A-Za-z0-9+/]{20,}'
patterns+='|postgres(ql)?://[^:/@[:space:]]+:[^@[:space:]]+@'

if git grep -nIE "$patterns" -- . ; then
  echo "::error::the lines above look like committed key values (§9 rule 19). Remove them, rotate the key, and keep values in the environment."
  exit 1
fi

echo "check-secrets: no key-shaped strings in tracked files"
