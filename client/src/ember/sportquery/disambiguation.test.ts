import { describe, it, expect } from 'vitest'
import { applyCandidate } from './disambiguation'

describe('applyCandidate', () => {
  it('swaps the ambiguous name for the chosen player', () => {
    expect(applyCandidate('williams rebounds last 5 games', 'Kenrich Williams (OKC, NBA)')).toBe('Kenrich Williams rebounds last 5 games')
  })

  it('handles suffixes and case', () => {
    expect(applyCandidate('how is Williams doing', 'Robert Williams III (POR, NBA)')).toBe('how is Robert Williams III doing')
  })

  it('prefixes the name when the question does not contain it', () => {
    expect(applyCandidate('his rebounds?', 'Jalen Williams (OKC, NBA)')).toBe('Jalen Williams his rebounds?')
  })
})
