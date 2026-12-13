#!/usr/bin/env node
//
// The `/rest/v1` prefix, for the integration layer's stack.
//
// Supabase's API answers under a path: the app's client — `@supabase/supabase-js`
// — always calls `${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/…`, because that is where
// Kong puts PostgREST. A bare PostgREST serves at the root, and given a path it
// does not know it answers `PGRST125 Invalid path specified in request URL` —
// which every route in the suite reported as a 500 until this existed.
//
// So the layer runs PostgREST directly and puts the prefix back in front of it,
// rather than standing up Supabase's whole gateway for one rewrite.
//
//   node scripts/integration-proxy.mjs <listen-port> <upstream-url>
import { createServer, request as httpRequest } from "node:http";

const [, , listenArg, upstreamArg] = process.argv;

if (!listenArg || !upstreamArg) {
  console.error("usage: integration-proxy.mjs <listen-port> <upstream-url>");
  process.exit(2);
}

const upstream = new URL(upstreamArg);

createServer((incoming, outgoing) => {
  const path = (incoming.url ?? "/").replace(/^\/rest\/v1/, "") || "/";

  const forwarded = httpRequest(
    {
      hostname: upstream.hostname,
      port: upstream.port,
      path,
      method: incoming.method,
      headers: { ...incoming.headers, host: upstream.host },
    },
    (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    },
  );

  forwarded.on("error", () => {
    outgoing.writeHead(502, { "content-type": "application/json" });
    outgoing.end(
      JSON.stringify({
        code: "PGRST000",
        message: "the integration proxy could not reach PostgREST",
      }),
    );
  });

  incoming.pipe(forwarded);
}).listen(Number(listenArg), "127.0.0.1");
