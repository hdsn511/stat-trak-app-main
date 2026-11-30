/**
 * Keeps one API Lambda container warm by hitting /health on a cron.
 *
 * It only helps the first visitor after an idle stretch: concurrent visitors
 * still land on cold containers. Provisioned concurrency is the only complete
 * fix and costs money continuously. See README.md.
 */

interface Env {
  /** Lambda Function URL, e.g. https://abc123.lambda-url.us-east-1.on.aws */
  API_ORIGIN: string
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const started = Date.now()
    try {
      const res = await fetch(`${env.API_ORIGIN.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(5000) })
      console.log(JSON.stringify({ msg: 'warm', status: res.status, ms: Date.now() - started }))
    } catch (err) {
      console.log(JSON.stringify({ msg: 'warm_failed', error: (err as Error).message, ms: Date.now() - started }))
    }
  },
}
