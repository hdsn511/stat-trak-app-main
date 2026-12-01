import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import FeedbackControl from './FeedbackControl'

// The real module builds a Supabase client from env vars the tests don't have.
vi.mock('@/lib/supabase', () => ({ getAccessToken: async () => 'test-token' }))

describe('FeedbackControl', () => {
  it('sends a thumbs up immediately', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    render(<FeedbackControl messageId="m1" send={send} />)
    fireEvent.click(screen.getByRole('button', { name: 'Helpful' }))
    await waitFor(() => expect(send).toHaveBeenCalledWith('m1', 'up', undefined, undefined))
    expect(await screen.findByText(/Thanks/)).toBeInTheDocument()
  })

  it('posts down with reason', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    render(<FeedbackControl messageId="m1" send={send} />)
    fireEvent.click(screen.getByRole('button', { name: 'Not right' }))
    fireEvent.click(screen.getByRole('button', { name: 'Wrong number' }))
    fireEvent.change(screen.getByRole('textbox', { name: /what was wrong/i }), { target: { value: 'off by 3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(send).toHaveBeenCalledWith('m1', 'down', 'wrong_number', 'off by 3'))
  })

  it('is disabled until the answer has a message id', () => {
    render(<FeedbackControl messageId={null} send={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Helpful' })).toBeDisabled()
  })

  it('says so when saving fails', async () => {
    const send = vi.fn().mockRejectedValue(new Error('nope'))
    render(<FeedbackControl messageId="m1" send={send} />)
    fireEvent.click(screen.getByRole('button', { name: 'Helpful' }))
    expect(await screen.findByText(/Couldn't save/)).toBeInTheDocument()
  })
})
