import { getCached, setCached } from '../config/redis'

/**
 * Two-layer read-through cache for the SportQuery pipeline.
 *
 * L1 is this container's memory: free and instant, but lost on every cold
 * start and not shared between containers. L2 is Upstash: survives cold starts
 * and is shared, but every hit is a billed command. Reads go L1 → L2 → compute.
 *
 * Only data is cached here (rows, indexes, factor bundles) — never narratives,
 * which depend on the conversation they were written for.
 */

const PREFIX = 'sq:v1:'
const l1 = new Map<string, { expires: number; value: unknown }>()

export async function layered<T>(
  key: string,
  ttlSec: number,
  compute: () => Promise<T>,
  opts: { l1TtlSec?: number } = {}
): Promise<T> {
  const full = PREFIX + key
  const l1Ttl = (opts.l1TtlSec ?? Math.min(ttlSec, 300)) * 1000

  const hit = l1.get(full)
  if (hit && hit.expires > Date.now()) return hit.value as T

  let remote: T | null = null
  try {
    remote = await getCached<T>(full)
  } catch {
    remote = null // a cache is never a reason to fail the request
  }
  if (remote !== null) {
    l1.set(full, { expires: Date.now() + l1Ttl, value: remote })
    return remote
  }

  const value = await compute()
  l1.set(full, { expires: Date.now() + l1Ttl, value })
  await setCached(full, value, ttlSec)
  return value
}

export function clearL1(): void {
  l1.clear()
}
