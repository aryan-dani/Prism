import { useEffect, useState } from 'react'
import {
  deleteExpoTicket,
  getExpoCase,
  getExpoConfig,
  getExpoReviewerMe,
  getExpoTicket,
  getStoredExpoReviewer,
  listExpoTickets,
  loginExpoReviewer,
  logoutExpoReviewer,
  setExpoThreshold,
  setExpoTicketReview,
  type ExpoConfig,
  type ExpoDelivery,
  type ExpoReviewer,
  type ExpoTicket,
  type ExpoTicketBrief,
  type ExpoTranscriptTurn,
} from '../api'

type Props = {
  ticketId: string | null
  onHome: () => void
  onDesk: () => void
  onOpenCase: (conversationId: string) => void
}

function formatWhen(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const clock = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Calcutta',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
  return `${clock} IST`
}

function deliveryLabel(delivery?: ExpoDelivery | null): string {
  if (!delivery) return 'Not recorded'
  if (delivery.state === 'queued') return 'Queued locally'
  if (delivery.state === 'not_delivered') return 'Not delivered'
  return delivery.state
}

function reviewLabel(state?: string): string {
  return state === 'handled' ? 'Handled' : 'Queued'
}

function orderedRanks(config: ExpoConfig): string[] {
  return Object.entries(config.confidence_rank)
    .sort((left, right) => left[1] - right[1])
    .map(([name]) => name)
}

export default function Review({ ticketId, onHome, onDesk, onOpenCase }: Props) {
  const [reviewer, setReviewer] = useState<ExpoReviewer | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [email, setEmail] = useState('reviewer@prism.local')
  const [password, setPassword] = useState('Prism2026!')
  const [signingIn, setSigningIn] = useState(false)
  const [tickets, setTickets] = useState<ExpoTicketBrief[]>([])
  const [open, setOpen] = useState<ExpoTicket | null>(null)
  const [thread, setThread] = useState<ExpoTranscriptTurn[]>([])
  const [threadNote, setThreadNote] = useState('')
  const [config, setConfig] = useState<ExpoConfig | null>(null)
  const [savingFloor, setSavingFloor] = useState(false)
  const [status, setStatus] = useState('Checking the reviewer sign-in…')

  useEffect(() => {
    const stored = getStoredExpoReviewer()
    if (!stored) {
      setAuthReady(true)
      setStatus('Sign in to review tickets.')
      return
    }
    let cancel = false
    void getExpoReviewerMe()
      .then((me) => {
        if (cancel) return
        setReviewer(me.role === 'reviewer' ? me : null)
        setStatus(me.role === 'reviewer' ? 'Tickets that left the desk.' : 'This sign-in cannot review tickets.')
      })
      .catch(() => {
        if (cancel) return
        setReviewer(null)
        setStatus('Sign in to review tickets.')
      })
      .finally(() => {
        if (!cancel) setAuthReady(true)
      })
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!reviewer) return
    let cancel = false
    void Promise.all([listExpoTickets(), getExpoConfig()])
      .then(([list, nextConfig]) => {
        if (cancel) return
        setTickets(list.tickets)
        setConfig(nextConfig)
        setStatus(list.tickets.length === 0 ? 'No ticket has left the desk.' : 'Tickets that left the desk.')
      })
      .catch((err: unknown) => {
        if (!cancel) setStatus(err instanceof Error ? err.message : 'Expo desk is offline')
      })
    return () => {
      cancel = true
    }
  }, [reviewer])

  useEffect(() => {
    if (!reviewer || !ticketId) {
      setOpen(null)
      setThread([])
      return
    }
    let cancel = false
    setStatus('Opening the ticket…')
    void getExpoTicket(ticketId)
      .then((ticket) => {
        if (cancel) return
        setOpen(ticket)
        setThread(ticket.transcript || [])
        setThreadNote('Conversation stored with the ticket.')
        setStatus(ticket.delivery?.detail || 'Delivery state was not recorded.')
        if (!ticket.conversation_id) return
        void getExpoCase(ticket.conversation_id)
          .then((conv) => {
            if (cancel) return
            const turns = (conv.turns || []).filter((turn) => turn.role === 'user' || turn.role === 'support')
            if (turns.length === 0) return
            setThread(turns.map((turn) => ({ role: turn.role, text: turn.text, at: turn.at })))
            setThreadNote('Full conversation with the model.')
          })
          .catch(() => {
            if (!cancel) setThreadNote('The live case is gone. This is the conversation stored with the ticket.')
          })
      })
      .catch((err: unknown) => {
        if (!cancel) {
          setOpen(null)
          setThread([])
          setStatus(err instanceof Error ? err.message : 'Could not open that ticket')
        }
      })
    return () => {
      cancel = true
    }
  }, [reviewer, ticketId])

  function choose(id: string) {
    window.location.hash = `#/review/${encodeURIComponent(id)}`
  }

  async function onSignIn(event: React.FormEvent) {
    event.preventDefault()
    setSigningIn(true)
    setStatus('Signing in…')
    try {
      const session = await loginExpoReviewer(email.trim(), password)
      setReviewer({ email: session.email, name: session.name, role: session.role })
      setStatus('Tickets that left the desk.')
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Sign-in failed')
    } finally {
      setSigningIn(false)
    }
  }

  async function onSignOut() {
    await logoutExpoReviewer()
    setReviewer(null)
    setTickets([])
    setOpen(null)
    setThread([])
    window.location.hash = '#/review'
    setStatus('Sign in to review tickets.')
  }

  async function saveFloor(next: string) {
    setSavingFloor(true)
    try {
      const saved = await setExpoThreshold(next)
      setConfig(saved)
      setStatus(`Confidence floor is ${saved.confidence_threshold}. Saved in the desk config.`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not save the confidence floor')
    } finally {
      setSavingFloor(false)
    }
  }

  async function removeTicket(id: string) {
    setStatus('Removing the ticket from the local outbox…')
    try {
      await deleteExpoTicket(id)
      setTickets((prev) => prev.filter((item) => item.id !== id))
      if (ticketId === id) {
        setOpen(null)
        setThread([])
        window.location.hash = '#/review'
      }
      setStatus('Removed from the local outbox. No email was sent.')
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not delete that ticket')
    }
  }

  async function chooseReview(id: string, state: 'queued' | 'handled') {
    setStatus(state === 'handled' ? 'Marking the ticket handled…' : 'Keeping the ticket queued…')
    try {
      const updated = await setExpoTicketReview(id, state)
      setOpen((current) => (current && current.id === id ? { ...current, ...updated } : current))
      setTickets((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, review: updated.review, delivery: updated.delivery } : item,
        ),
      )
      setStatus(
        state === 'handled'
          ? 'Marked handled. It remains in the local outbox. No email was sent.'
          : 'Kept queued in the local outbox. No email was sent.',
      )
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not update that ticket')
    }
  }

  const summary = open?.summary
  const delivery = open?.delivery
  const reviewState = open?.review?.state === 'handled' ? 'handled' : 'queued'

  if (!authReady) {
    return (
      <div className="desk">
        <section className="desk-sheet" aria-label="Reviewer sign-in">
          <p className="desk-note">{status}</p>
        </section>
      </div>
    )
  }

  if (!reviewer) {
    return (
      <div className="desk">
        <aside className="desk-queue">
          <button type="button" className="brand-home desk-brand" onClick={onHome}>
            <div className="brand-mark">Prism</div>
            <div className="brand-sub">Expo review</div>
          </button>
          <p className="desk-note">One role reviews tickets. The same sign-in opens the desk and can ask the model.</p>
        </aside>
        <section className="desk-sheet" aria-label="Reviewer sign-in">
          <header className="desk-sheet-bar">
            <div>
              <p className="section-label">Reviewer</p>
              <h1>Sign in</h1>
            </div>
          </header>
          <form className="desk-sign-in" onSubmit={(event) => void onSignIn(event)}>
            <p className="desk-note">
              Reviewer: reviewer@prism.local
              <br />
              Password: Prism2026!
            </p>
            <label className="field">
              Email
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <label className="field">
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={signingIn}>
              {signingIn ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="desk-review-status" role="status">
              {status}
            </p>
          </form>
        </section>
      </div>
    )
  }

  return (
    <div className="desk">
      <aside className="desk-queue">
        <button type="button" className="brand-home desk-brand" onClick={onHome}>
          <div className="brand-mark">Prism</div>
          <div className="brand-sub">Expo review</div>
        </button>
        <button type="button" className="btn btn-primary desk-switch" onClick={onDesk}>
          Open the desk
        </button>
        <button type="button" className="btn btn-ghost desk-switch" onClick={() => void onSignOut()}>
          Sign out
        </button>
        <p className="desk-note">Signed in as {reviewer.name}. This sign-in can ask the model on the desk.</p>
        <p className="section-label">Tickets</p>
        <div className="desk-queue-list" role="list">
          {tickets.length === 0 && <p className="desk-note">No tickets yet.</p>}
          {tickets.map((item) => (
            <div key={item.id} className={`desk-case-row${item.id === ticketId ? ' is-active' : ''}`} role="listitem">
              <button type="button" className="desk-case-link" onClick={() => choose(item.id)}>
                <span className="desk-case-title">{item.summary?.product || item.id}</span>
                <span className="desk-case-pills">
                  <span className={`desk-pill desk-pill-${item.delivery?.state || 'not_delivered'}`}>
                    {deliveryLabel(item.delivery)}
                  </span>
                  <span className={`desk-pill desk-pill-${item.review?.state === 'handled' ? 'handled' : 'queued'}`}>
                    {reviewLabel(item.review?.state)}
                  </span>
                </span>
                <span className="desk-case-preview">{item.preview || item.summary?.failed}</span>
              </button>
              <button
                type="button"
                className="desk-case-delete"
                aria-label={`Delete ${item.id}`}
                onClick={() => void removeTicket(item.id)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
        <div className="desk-floor">
          <p className="section-label">Confidence floor</p>
          {config ? (
            <label className="field">
              Rank
              <select
                aria-label="Confidence floor"
                value={config.confidence_threshold}
                disabled={savingFloor}
                onChange={(event) => void saveFloor(event.target.value)}
              >
                {orderedRanks(config).map((rank) => (
                  <option key={rank} value={rank}>
                    {rank}
                  </option>
                ))}
              </select>
              <p className="desk-floor-value">{config.confidence_threshold}</p>
            </label>
          ) : (
            <p className="desk-note">The desk config is still loading.</p>
          )}
          <p className="desk-note">
            {config?.confidence_threshold === 'none'
              ? 'The floor is none. A cited answer stands even when confidence is low.'
              : `Below ${config?.confidence_threshold ?? 'the floor'}, the desk does not guess.`}
          </p>
        </div>
        <div className="desk-floor">
          <p className="section-label">Delivery</p>
          <p className="desk-note">
            The summary is what the Kohler team would receive. This adapter keeps the local outbox. It does not send
            email.
          </p>
        </div>
      </aside>

      <section className="desk-sheet" aria-label="Ticket review">
        <header className="desk-sheet-bar">
          <div>
            <p className="section-label">Review</p>
            <h1>{open ? open.id : 'Ticket'}</h1>
          </div>
          {open ? (
            <span className="desk-review-actions">
              <span className={`desk-pill desk-pill-${delivery?.state || 'not_delivered'}`}>
                {deliveryLabel(delivery)}
              </span>
              <span className={`desk-pill desk-pill-${reviewState}`}>{reviewLabel(reviewState)}</span>
            </span>
          ) : null}
        </header>

        <div className="desk-log">
          {!open && (
            <div className="desk-empty">
              <h2>{tickets.length === 0 ? 'Nothing has left the desk.' : 'Open a ticket.'}</h2>
              <p>{status}</p>
            </div>
          )}
          {open && summary && (
            <article className="desk-entry specialist">
              <header>
                <span className="who">For Kohler</span>
                <time dateTime={open.created_at}>{formatWhen(open.created_at)}</time>
              </header>
              <p className="desk-note">This summary is what the team would receive. No email is sent.</p>
              <dl className="desk-summary">
                <dt>Product</dt>
                <dd data-summary-product={summary.product}>{summary.product}</dd>
                <dt>What failed</dt>
                <dd>{summary.failed}</dd>
                <dt>Already tried</dt>
                <dd>{summary.tried}</dd>
                <dt>Customer wants</dt>
                <dd>{summary.wants}</dd>
              </dl>
              <p className="desk-delivery" data-delivery-state={delivery?.state || 'missing'} role="status">
                {delivery?.detail || 'Delivery state was not recorded. Do not treat this as sent.'}
              </p>
              {delivery?.emailed === false && <p className="desk-note">No email was sent.</p>}
              <div className="desk-review-actions">
                <button
                  type="button"
                  className={`btn ${reviewState === 'queued' ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => void chooseReview(open.id, 'queued')}
                >
                  Keep queued
                </button>
                <button
                  type="button"
                  className={`btn ${reviewState === 'handled' ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => void chooseReview(open.id, 'handled')}
                >
                  Mark handled
                </button>
                {open.conversation_id ? (
                  <button type="button" className="btn btn-ghost" onClick={() => onOpenCase(open.conversation_id)}>
                    Open on the desk
                  </button>
                ) : null}
                <button type="button" className="btn btn-ghost" onClick={() => void removeTicket(open.id)}>
                  Delete
                </button>
              </div>
            </article>
          )}
          {open && (
            <article className="desk-entry">
              <header>
                <span className="who">Conversation</span>
              </header>
              <p className="desk-note">{threadNote}</p>
              {thread.length === 0 && <p className="desk-note">No conversation was stored.</p>}
              {thread.map((turn, index) => (
                <div key={`${turn.at || index}-${index}`} className="desk-transcript-line">
                  <span className={turn.role === 'user' ? 'who customer' : 'who'}>
                    {turn.role === 'user' ? 'Customer' : 'Model'}
                  </span>
                  <p>{turn.text}</p>
                </div>
              ))}
            </article>
          )}
        </div>
        <p className="desk-review-status" role="status">
          {status}
        </p>
      </section>
    </div>
  )
}
