const bootStart = Date.now();

import { app } from './app';
import { warmParser } from './services/sqlValidator';
import { warmPool } from './services/sportqueryDB';
import { loadEntityIndex } from './sportquery/resolve/entities';

/**
 * Lambda entrypoint, for the AWS Lambda Web Adapter layer.
 *
 * LWA is code-agnostic: it runs this as an ordinary HTTP server and translates
 * Function URL invocations into requests against it, so the Express app needs no
 * adapter shim and behaves exactly as it does locally.
 *
 * No dotenv here — Lambda supplies configuration as real environment variables.
 * No scheduler here — see server.ts.
 */
const PORT = process.env.PORT || 8000;

const server = app.listen(PORT, () => {
  const bootMs = Date.now() - bootStart;
  console.log(JSON.stringify({ level: 'info', msg: 'boot', bootMs }));
  // Prewarm off the request path: these would otherwise run inside the first
  // SportQuery question a cold container serves. Never awaited, never fatal.
  void warmParser();
  void warmPool();
  void loadEntityIndex().catch(() => undefined);
});

// Cold-start telemetry: how long after boot the first request arrived. LWA's
// readiness probe hits /health first, so the path tells the two apart.
server.once('request', (req) => {
  console.log(
    JSON.stringify({ level: 'info', msg: 'first_request', sinceBootMs: Date.now() - bootStart, path: req.url })
  );
});
