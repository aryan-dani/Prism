import { useEffect, useState } from 'react'
import {
  getExpoTicket,
  listExpoTickets,
  type ExpoDelivery,
  type ExpoTicket,
  type ExpoTicketBrief,
} from '../api'

type Props = {
  ticketId: string | null
  onHome: () => void
  onDesk: () => void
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

export default function Review({ ticketId, onHome, onDesk }: Props) {
  const [tickets, setTickets] = useState<ExpoTicketBrief[]>([])
  const [open, setOpen] = useState<ExpoTicket | null>(null)
  const [status, setStatus] = useState('Loading tickets…')

  useEffect(() => {
    let cancel = false
    void listExpoTickets()
      .then((list) => {
        if (cancel) return
        setTickets(list.tickets)
        setStatus(list.tickets.length === 0 ? 'No ticket has left the desk.' : 'Tickets that left the desk.')
      })
      .catch((err: unknown) => {
        if (!cancel) setStatus(err instanceof Error ? err.message : 'Expo desk is offline')
      })
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!ticketId) {
      setOpen(null)
      return
    }
    let cancel = false
    setStatus('Opening the ticket…')
    void getExpoTicket(ticketId)
      .then((ticket) => {
        if (cancel) return
        setOpen(ticket)
        setStatus(ticket.delivery?.detail || 'Delivery state was not recorded.')
      })
      .catch((err: unknown) => {
        if (!cancel) {
          setOpen(null)
          setStatus(err instanceof Error ? err.message : 'Could not open that ticket')
        }
      })
    return () => {
      cancel = true
    }
  }, [ticketId])

  function choose(id: string) {
    window.location.hash = `#/review/${encodeURIComponent(id)}`
  }

  const summary = open?.summary
  const delivery = open?.delivery

  return (
    <div className="desk">
      <aside className="desk-queue">
        <button type="button" className="brand-home desk-brand" onClick={onHome}>
          <div className="brand-mark">Prism</div>
          <div className="brand-sub">Expo review</div>
        </button>
        <button type="button" className="btn btn-primary desk-switch" onClick={onDesk}>
          Back to the desk
        </button>
        <p className="section-label">Tickets</p>
        <div className="desk-queue-list" role="list">
          {tickets.length === 0 && <p className="desk-note">No tickets yet.</p>}
          {tickets.map((item) => (
            <button
              key={item.id}
              type="button"
              role="listitem"
              className={`desk-case-link${item.id === ticketId ? ' is-active' : ''}`}
              onClick={() => choose(item.id)}
            >
              <span className="desk-case-title">{item.summary?.product || item.id}</span>
              <span className={`desk-pill desk-pill-${item.delivery?.state || 'not_delivered'}`}>
                {deliveryLabel(item.delivery)}
              </span>
              <span className="desk-case-preview">{item.preview || item.summary?.failed}</span>
            </button>
          ))}
        </div>
        <div className="desk-floor">
          <p className="section-label">Delivery</p>
          <p className="desk-note">
            The summary is what the Kohler team receives. This adapter writes a local outbox. It does not send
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
            <span className={`desk-pill desk-pill-${delivery?.state || 'not_delivered'}`}>
              {deliveryLabel(delivery)}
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
              <p className="desk-note">This summary is what the team receives.</p>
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
            </article>
          )}
          {open && (
            <article className="desk-entry">
              <header>
                <span className="who">Transcript</span>
              </header>
              {(open.transcript || []).length === 0 && <p className="desk-note">No transcript was stored.</p>}
              {(open.transcript || []).map((turn, index) => (
                <div key={`${turn.at || index}-${index}`} className="desk-transcript-line">
                  <span className={turn.role === 'user' ? 'who customer' : 'who'}>
                    {turn.role === 'user' ? 'Customer' : 'Expo desk'}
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
