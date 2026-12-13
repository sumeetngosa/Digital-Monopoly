#!/usr/bin/env node
//
// Mints a JWT for the integration layer's local PostgREST, signed with the
// secret `scripts/integration-test.sh` started it with.
//
//   node scripts/integration-jwt.mjs <secret> <role>
//
// The anon and service-role keys the suite uses are minted this way. It is a
// stand-in for Supabase's own keys and never leaves this machine: nothing here
// is a credential for any real project.
import { createHmac } from "node:crypto";

const [secret, role] = process.argv.slice(2);

if (!secret || !role) {
  console.error("usage: integration-jwt.mjs <secret> <role>");
  process.exit(2);
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const header = b64({ alg: "HS256", typ: "JWT" });
const now = Math.floor(Date.now() / 1000);
const payload = b64({ role, iat: now, exp: now + 3600 });

console.log(
  `${header}.${payload}.${createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url")}`,
);
