# API warmer (optional, not deployed)

A Cloudflare Worker that calls the API Lambda's `/health` every 5 minutes so one
container stays warm. It does not touch SportQuery or the database.

## When to deploy it

Only if cold starts actually hurt. The API now logs `boot` and `first_request`
lines (see `server/src/lambda.ts`). Check CloudWatch for how often requests land
on a fresh container and how long `sinceBootMs` is before deciding. A curl check
on 2026-11-30 measured about 2.2 s extra for a cold request.

## Deploy

```bash
cd infra/warmer
npx wrangler deploy
npx wrangler secret put API_ORIGIN   # the Lambda Function URL (Pages env API_ORIGIN)
```

`/health` is outside `/api`, so it needs no proxy secret.

## Limits to check first

- Cloudflare's free plan includes Workers cron triggers. Confirm the current
  limits on Cloudflare's pricing page before relying on them.
- One warm container is all this buys. Concurrent users still hit cold ones.
  Provisioned concurrency is the real fix and is billed whether or not it is used.
- GitHub Actions would also work (the repo is public, so minutes are free), but
  scheduled workflows are often delayed by 10+ minutes, which defeats the purpose.
