import { useEffect, useState } from 'react'
import Review from './Review'
import Support from './Support'

type Props = {
  warmNote?: string | null
  onHome: () => void
}

function reviewTicketId(): string | null {
  const hash = window.location.hash
  if (!hash.startsWith('#/review')) return null
  const raw = hash.slice('#/review'.length).replace(/^\//, '').trim()
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export default function Desk({ warmNote, onHome }: Props) {
  const [review, setReview] = useState(() => window.location.hash.startsWith('#/review'))
  const [ticketId, setTicketId] = useState<string | null>(reviewTicketId)
  const [focusCaseId, setFocusCaseId] = useState<string | null>(null)

  useEffect(() => {
    const sync = () => {
      const onReview = window.location.hash.startsWith('#/review')
      setReview(onReview)
      setTicketId(onReview ? reviewTicketId() : null)
    }
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  if (review) {
    return (
      <Review
        ticketId={ticketId}
        onHome={onHome}
        onDesk={() => {
          setFocusCaseId(null)
          window.location.hash = '#/chat'
        }}
        onOpenCase={(conversationId) => {
          setFocusCaseId(conversationId)
          window.location.hash = '#/chat'
        }}
      />
    )
  }

  return (
    <Support
      warmNote={warmNote}
      focusCaseId={focusCaseId}
      onHome={onHome}
      onReview={(id) => {
        window.location.hash = id ? `#/review/${encodeURIComponent(id)}` : '#/review'
      }}
    />
  )
}
