import { describe, it, expect, vi, beforeEach } from 'vitest'

const getCached = vi.fn()
const setCached = vi.fn()
vi.mock('../src/config/redis', () => ({
  getCached: (...a: unknown[]) => getCached(...a),
  setCached: (...a: unknown[]) => setCached(...a),
}))

import { layered, clearL1 } from '../src/sportquery/cache'

beforeEach(() => {
  clearL1()
  getCached.mockReset()
  setCached.mockReset()
})

describe('layered', () => {
  it('returns L1 hit without calling redis or compute', async () => {
    getCached.mockResolvedValue(null)
    const compute = vi.fn().mockResolvedValue({ v: 1 })
    await layered('k', 60, compute)
    getCached.mockClear()
    const again = await layered('k', 60, compute)
    expect(again).toEqual({ v: 1 })
    expect(compute).toHaveBeenCalledTimes(1)
    expect(getCached).not.toHaveBeenCalled()
  })

  it('falls back to redis then fills L1', async () => {
    getCached.mockResolvedValue({ v: 'redis' })
    const compute = vi.fn()
    expect(await layered('k2', 60, compute)).toEqual({ v: 'redis' })
    expect(getCached).toHaveBeenCalledWith('sq:v1:k2')
    expect(compute).not.toHaveBeenCalled()
    getCached.mockClear()
    expect(await layered('k2', 60, compute)).toEqual({ v: 'redis' })
    expect(getCached).not.toHaveBeenCalled()
  })

  it('computes once and writes both layers with the ttl', async () => {
    getCached.mockResolvedValue(null)
    const compute = vi.fn().mockResolvedValue([1, 2])
    expect(await layered('k3', 900, compute)).toEqual([1, 2])
    expect(setCached).toHaveBeenCalledWith('sq:v1:k3', [1, 2], 900)
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it('expires L1 after its ttl', async () => {
    vi.useFakeTimers()
    try {
      getCached.mockResolvedValue(null)
      const compute = vi.fn().mockResolvedValueOnce('a').mockResolvedValueOnce('b')
      expect(await layered('k4', 60, compute)).toBe('a')
      vi.advanceTimersByTime(61_000)
      expect(await layered('k4', 60, compute)).toBe('b')
    } finally {
      vi.useRealTimers()
    }
  })

  it('redis failure degrades to compute', async () => {
    // getCached already swallows errors and returns null; a rejecting mock
    // models a bug there, which must still not fail the request.
    getCached.mockRejectedValue(new Error('down'))
    const compute = vi.fn().mockResolvedValue('fresh')
    expect(await layered('k5', 60, compute)).toBe('fresh')
  })
})
