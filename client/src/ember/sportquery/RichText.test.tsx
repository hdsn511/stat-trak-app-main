import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import RichText from './RichText'

describe('RichText', () => {
  it('renders bullets that follow a headline line in the same block', () => {
    render(<RichText text={'**Luka** cleared it in **7 of 10**.\n- vs HOU: 3 of 6\n- Back-to-back tonight'} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText('Luka').tagName).toBe('STRONG')
    expect(screen.queryByText(/^- /)).toBeNull()
  })

  it('keeps plain paragraphs as paragraphs', () => {
    render(<RichText text={'One line.\n\nAnother line.'} />)
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByText('Another line.')).toBeInTheDocument()
  })
})
