import { describe, it, expect } from 'vitest'
import { warmParser, validateSql } from '../src/services/sqlValidator'
import { warmPool } from '../src/services/sportqueryDB'

describe('prewarm', () => {
  it('warmParser initializes the parser so validation works after it', async () => {
    await expect(warmParser()).resolves.toBeUndefined()
    const v = await validateSql('SELECT 1')
    expect(v.ok).toBe(true)
  })

  it('warmPool never throws, even without a configured database', async () => {
    await expect(warmPool()).resolves.toBeUndefined()
  })
})
