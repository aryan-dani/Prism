import { useEffect, useRef, useState } from 'react'
import {
  deleteAllExpoTickets,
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
  type ExpoReviewer,
  type ExpoTicket,
  type ExpoTicketBrief,
  type ExpoTranscriptTurn,
} from '../api'
import AnswerView from './AnswerView'
import { reviewStatusLabel, stated, ticketRowCopy } from './queueCopy'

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

function orderedRanks(config: ExpoConfig): string[] {
  return Object.entries(config.confidence_rank)
    .sort((left, right) => left[1] - right[1])
    .map(([name]) => name)
}

function firstUserQuestion(ticket: ExpoTicket | ExpoTicketBrief): string {
  const turns = 'transcript' in ticket ? ticket.transcript || [] : []
  for (const turn of turns) {
    if (turn.role === 'user' && stated(turn.text)) return stated(turn.text)
  }
  return stated((ticket as ExpoTicket).question)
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
  const [rankOpen, setRankOpen] = useState(false)
  const [rankBox, setRankBox] = useState<{ left: number; bottom: number; width: number } | null>(null)
  const [clearing, setClearing] = useState(false)
  const [status, setStatus] = useState('Checking the reviewer sign-in…')
  const rankRef = useRef<HTMLDivElement>(null)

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
    if (!rankOpen) return
    function onPointer(event: MouseEvent) {
      if (!rankRef.current?.contains(event.target as Node)) setRankOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setRankOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [rankOpen])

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
        setThreadNote('')
        setStatus('In the local outbox.')
        if (!ticket.conversation_id) return
        void getExpoCase(ticket.conversation_id)
          .then((conv) => {
            if (cancel) return
            const turns = (conv.turns || []).filter((turn) => turn.role === 'user' || turn.role === 'support')
            if (turns.length === 0) return
            setThread(turns.map((turn) => ({ role: turn.role, text: turn.text, at: turn.at })))
            setThreadNote('')
          })
          .catch(() => {
            if (!cancel) setThreadNote('Saved with the ticket.')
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

  function toggleRank() {
    if (rankOpen) {
      setRankOpen(false)
      return
    }
    const rect = rankRef.current?.getBoundingClientRect()
    if (!rect) return
    setRankBox({
      left: rect.left,
      bottom: window.innerHeight - rect.top + 8,
      width: Math.max(rect.width, 9.5 * 16),
    })
    setRankOpen(true)
  }

  async function saveFloor(next: string) {
    setRankOpen(false)
    if (config?.confidence_threshold === next) return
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

  async function removeAllTickets() {
    if (tickets.length === 0 || clearing) return
    setClearing(true)
    setStatus('Clearing the local outbox…')
    try {
      const result = await deleteAllExpoTickets()
      setTickets([])
      setOpen(null)
      setThread([])
      window.location.hash = '#/review'
      setStatus(
        result.count
          ? `Removed ${result.count} ticket${result.count === 1 ? '' : 's'} from the local outbox. No email was sent.`
          : 'The local outbox was already empty.',
      )
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not clear the outbox')
    } finally {
      setClearing(false)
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
  const openCopy = open
    ? ticketRowCopy({
        ...open,
        question: firstUserQuestion(open) || open.question,
      })
    : null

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
    <div className="desk desk-review">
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
        <div className="desk-queue-head">
          <p className="section-label">Tickets</p>
          <button
            type="button"
            className="desk-clear-all"
            disabled={tickets.length === 0 || clearing}
            onClick={() => void removeAllTickets()}
          >
            {clearing ? 'Deleting…' : 'Delete all'}
          </button>
        </div>
        <div className="desk-queue-list" role="list">
          {tickets.length === 0 && <p className="desk-note">No tickets yet.</p>}
          {tickets.map((item) => {
            const copy = ticketRowCopy(item)
            const chip = reviewStatusLabel(item.review?.state)
            const chipTone = item.review?.state === 'handled' ? 'handled' : 'queued'
            return (
              <div key={item.id} className={`desk-case-row${item.id === ticketId ? ' is-active' : ''}`} role="listitem">
                <button type="button" className="desk-case-link" onClick={() => choose(item.id)}>
                  <span className="desk-case-title">{copy.product}</span>
                  <span className={`desk-pill desk-pill-${chipTone}`}>{chip}</span>
                  <span className="desk-case-preview">{copy.problem}</span>
                  {copy.when ? <span className="desk-case-when">{copy.when} IST</span> : null}
                </button>
                <button
                  type="button"
                  className="desk-case-delete"
                  aria-label={`Delete ${copy.product}`}
                  onClick={() => void removeTicket(item.id)}
                >
                  Delete
                </button>
              </div>
            )
          })}
        </div>
        <div className="desk-floor">
          <div className="desk-floor-row">
            <p className="section-label">Confidence floor</p>
            {config ? (
              <div className="desk-rank" ref={rankRef}>
                <button
                  type="button"
                  className="desk-rank-trigger"
                  aria-label="Confidence floor"
                  aria-haspopup="listbox"
                  aria-expanded={rankOpen}
                  disabled={savingFloor}
                  onClick={toggleRank}
                >
                  <span>{config.confidence_threshold}</span>
                  <span className="desk-rank-caret" aria-hidden="true" />
                </button>
                {rankOpen && rankBox && (
                  <ul
                    className="desk-rank-menu"
                    role="listbox"
                    aria-label="Rank"
                    style={{ left: rankBox.left, bottom: rankBox.bottom, width: rankBox.width }}
                  >
                    {orderedRanks(config).map((rank) => (
                      <li key={rank} role="option" aria-selected={rank === config.confidence_threshold}>
                        <button
                          type="button"
                          className={`desk-rank-option${rank === config.confidence_threshold ? ' is-active' : ''}`}
                          onClick={() => void saveFloor(rank)}
                        >
                          {rank}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <p className="desk-note">Loading…</p>
            )}
          </div>
          <p className="desk-note desk-floor-hint">
            {config?.confidence_threshold === 'none' ? 'Any confidence. No email.' : `Below ${config?.confidence_threshold ?? 'the floor'}, no guess. No email.`}
          </p>
        </div>
      </aside>

      <section className="desk-sheet" aria-label="Ticket review">
        <header className="desk-sheet-bar">
          <div>
            <p className="section-label">Review</p>
            <h1>{openCopy ? openCopy.product : 'Ticket'}</h1>
            {openCopy ? <p className="desk-sheet-sub">{openCopy.problem}</p> : null}
          </div>
          {open ? (
            <span className={`desk-pill desk-pill-${reviewState}`}>{reviewStatusLabel(reviewState)}</span>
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
            <article className="desk-entry specialist desk-card desk-rise">
              <div className="desk-bubble">
              <header>
                <span className="who">For Kohler</span>
                <time dateTime={open.created_at}>{formatWhen(open.created_at)}</time>
              </header>
              <dl className="desk-summary">
                <dt>Product</dt>
                <dd data-summary-product={summary.product}>{stated(summary.product) || openCopy?.product || '—'}</dd>
                {(stated(summary.failed) || openCopy?.problem) && (
                  <>
                    <dt>What failed</dt>
                    <dd>{stated(summary.failed) || openCopy?.problem}</dd>
                  </>
                )}
                {stated(summary.tried) && (
                  <>
                    <dt>Already tried</dt>
                    <dd>{stated(summary.tried)}</dd>
                  </>
                )}
                {(() => {
                  const wants = stated(summary.wants) || firstUserQuestion(open)
                  const failed = stated(summary.failed) || openCopy?.problem || ''
                  if (!wants || wants === failed) return null
                  return (
                    <>
                      <dt>Customer wants</dt>
                      <dd>{wants}</dd>
                    </>
                  )
                })()}
              </dl>
              <p className="desk-note" data-delivery-state={delivery?.state || 'missing'}>
                Local outbox. No email was sent.
              </p>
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
              </div>
            </article>
          )}
          {open && (
            <div className="desk-thread">
              {threadNote ? <p className="desk-note">{threadNote}</p> : null}
              {thread.length === 0 && <p className="desk-note">No conversation was stored.</p>}
              {thread.map((turn, index) => {
                const customer = turn.role === 'user'
                return (
                  <article
                    key={`${turn.at || index}-${index}`}
                    className={`desk-entry ${customer ? 'customer' : 'specialist'} desk-card`}
                  >
                    <div className="desk-bubble">
                      <header>
                        <span className="who">{customer ? 'Customer' : 'Desk'}</span>
                      </header>
                      {customer ? <p>{turn.text}</p> : <AnswerView text={turn.text} />}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
        <p className="desk-review-status" role="status">
          {status}
        </p>
      </section>
    </div>
  )
}
