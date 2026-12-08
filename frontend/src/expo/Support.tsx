import { useEffect, useRef, useState } from 'react'
import {
  askExpoCase,
  createExpoCase,
  getExpoCase,
  getExpoConfig,
  listExpoCases,
  raiseExpoTicket,
  type ExpoCase,
  type ExpoConfig,
  type ExpoTurn,
} from '../api'

type Props = {
  warmNote?: string | null
  onHome: () => void
}

type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((ev: { results: ArrayLike<{ 0?: { transcript?: string } }> }) => void) | null
  onerror: ((ev: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

const PROMPTS = [
  'The Blade spray is weak. What should I check first?',
  'How do I seat the Sensate faucet?',
  'The Numi seat is not heating.',
]

const FULL_DUPLEX_GAP =
  'Push-to-talk stays on this desk. Full duplex is missing: there is no realtime speech model on this stack, so the microphone cannot stay open while the reply is spoken, and there is no barge-in.'

const STATUS_LABEL: Record<string, string> = {
  thinking: 'Thinking',
  open: 'Open',
  answered: 'Answered',
  offer: 'Ticket offered',
  ticket: 'Ticket open',
}

function speechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike
    webkitSpeechRecognition?: new () => SpeechRecognitionLike
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const clock = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Calcutta',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
  return `${clock} IST`
}

function confidenceTone(confidence?: string | null): string {
  switch ((confidence || '').toLowerCase()) {
    case 'high':
      return 'ok'
    case 'medium':
      return 'mid'
    case 'low':
    case 'none':
      return 'warn'
    default:
      return ''
  }
}

export default function Support({ warmNote, onHome }: Props) {
  const [cases, setCases] = useState<ExpoCase[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [turns, setTurns] = useState<ExpoTurn[]>([])
  const [draft, setDraft] = useState('')
  const [config, setConfig] = useState<ExpoConfig | null>(null)
  const [status, setStatus] = useState('The desk is clear.')
  const [thinking, setThinking] = useState<Record<string, boolean>>({})
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [heard, setHeard] = useState('')
  const [raising, setRaising] = useState<string | null>(null)
  const [canListen, setCanListen] = useState(false)
  const [canSpeak, setCanSpeak] = useState(false)

  const activeIdRef = useRef<string | null>(null)
  const revisions = useRef<Record<string, number>>({})
  const bodies = useRef<Record<string, ExpoCase>>({})
  const acceptRef = useRef<(conv: ExpoCase) => void>(() => {})
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const talkGen = useRef(0)
  const talkShouldSend = useRef(false)
  const talkTranscript = useRef('')
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setCanListen(speechRecognitionCtor() !== null)
    setCanSpeak(typeof window.speechSynthesis !== 'undefined')
  }, [])

  function remember(conv: ExpoCase) {
    revisions.current[conv.id] = Math.max(revisions.current[conv.id] ?? 0, conv.revision ?? 0)
    if (conv.turns) bodies.current[conv.id] = conv
    setCases((prev) => {
      const summary: ExpoCase = { ...conv, turns: undefined }
      const rest = prev.filter((item) => item.id !== conv.id)
      return [summary, ...rest].sort((a, b) => ((a.updated_at || '') < (b.updated_at || '') ? 1 : -1))
    })
    if (activeIdRef.current === conv.id && conv.turns) setTurns(conv.turns)
  }

  acceptRef.current = (conv: ExpoCase) => {
    const seen = revisions.current[conv.id] ?? 0
    if ((conv.revision ?? 0) < seen) return
    remember(conv)
  }

  useEffect(() => {
    let cancel = false
    void (async () => {
      try {
        const [nextConfig, list] = await Promise.all([getExpoConfig(), listExpoCases()])
        if (cancel) return
        setConfig(nextConfig)
        setCases(list.conversations)
        for (const item of list.conversations) revisions.current[item.id] = item.revision ?? 0
        const first = list.conversations[0]
        if (!first) return
        activeIdRef.current = first.id
        setActiveId(first.id)
        const full = await getExpoCase(first.id)
        if (!cancel) acceptRef.current(full)
      } catch (err) {
        if (!cancel) setStatus(err instanceof Error ? err.message : 'Expo desk is offline')
      }
    })()
    return () => {
      cancel = true
      talkShouldSend.current = false
      try {
        recognitionRef.current?.abort()
      } catch {
        /* ignore */
      }
      window.speechSynthesis?.cancel()
    }
  }, [])

  const activePending = Boolean(
    (activeId && thinking[activeId]) || cases.find((item) => item.id === activeId)?.pending,
  )

  useEffect(() => {
    if (!activeId || !activePending) return
    const id = activeId
    const timer = window.setInterval(() => {
      void getExpoCase(id)
        .then((conv) => acceptRef.current(conv))
        .catch(() => undefined)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [activeId, activePending])

  useEffect(() => {
    const node = sheetRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [turns, activePending, activeId])

  function stopSpeaking() {
    window.speechSynthesis?.cancel()
    setSpeaking(false)
  }

  function speakReply(text: string) {
    if (!window.speechSynthesis) return
    const spoken = text.replace(/\s+/g, ' ').trim()
    if (!spoken) return
    stopSpeaking()
    const utter = new SpeechSynthesisUtterance(spoken)
    utter.rate = 1
    utter.onend = () => setSpeaking(false)
    utter.onerror = () => setSpeaking(false)
    setSpeaking(true)
    window.speechSynthesis.speak(utter)
  }

  async function openCase(id: string) {
    if (id === activeIdRef.current) return
    activeIdRef.current = id
    setActiveId(id)
    const cached = bodies.current[id]
    setTurns(cached?.turns ?? [])
    try {
      const full = await getExpoCase(id)
      acceptRef.current(full)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not reopen that case')
    }
  }

  async function openNew() {
    setStatus('Opening a case…')
    try {
      const created = await createExpoCase()
      activeIdRef.current = created.id
      setActiveId(created.id)
      setTurns([])
      acceptRef.current(created)
      setStatus('New case')
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not open a case')
    }
  }

  async function send(text: string, options?: { speak?: boolean }) {
    const message = text.trim()
    if (!message) return
    talkShouldSend.current = false
    try {
      recognitionRef.current?.abort()
    } catch {
      /* ignore */
    }
    setListening(false)
    let caseId = activeIdRef.current
    if (caseId && thinking[caseId]) return
    setDraft('')
    setHeard('')
    setStatus('Thinking…')
    if (!caseId) {
      try {
        const created = await createExpoCase()
        acceptRef.current(created)
        caseId = created.id
        if (activeIdRef.current === null) {
          activeIdRef.current = created.id
          setActiveId(created.id)
          setTurns([])
        }
      } catch (err) {
        setDraft(message)
        setStatus(err instanceof Error ? err.message : 'Could not open a case')
        return
      }
    }
    const sentId = caseId
    setThinking((prev) => ({ ...prev, [sentId]: true }))
    if (activeIdRef.current === sentId) {
      setTurns((prev) => [
        ...prev,
        {
          id: `local-${crypto.randomUUID()}`,
          role: 'user',
          text: message,
          at: new Date().toISOString(),
        },
      ])
    }
    try {
      const result = await askExpoCase(sentId, message)
      acceptRef.current(result.conversation)
      if (result.turn.cached) setStatus('Answered from the frequent-question cache')
      else if (result.turn.offer_ticket) setStatus('Below the confidence floor. No repair fact was stated.')
      else setStatus('Answered from the manuals')
      if (options?.speak && activeIdRef.current === sentId) speakReply(result.turn.text)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'The desk could not finish')
    } finally {
      setThinking((prev) => ({ ...prev, [sentId]: false }))
    }
  }

  function startTalk() {
    const Ctor = speechRecognitionCtor()
    if (!Ctor) {
      setStatus('This browser has no speech recognizer. Type the question instead.')
      return
    }
    if (activeId && thinking[activeId]) return
    stopSpeaking()
    const gen = ++talkGen.current
    talkShouldSend.current = false
    try {
      recognitionRef.current?.abort()
    } catch {
      /* ignore */
    }
    const unlock = new SpeechSynthesisUtterance(' ')
    unlock.volume = 0
    window.speechSynthesis?.resume()
    window.speechSynthesis?.speak(unlock)
    talkTranscript.current = ''
    talkShouldSend.current = true
    const rec = new Ctor()
    recognitionRef.current = rec
    rec.continuous = false
    rec.interimResults = true
    rec.lang = 'en-IN'
    rec.onresult = (ev) => {
      let text = ''
      for (let i = 0; i < ev.results.length; i++) {
        text += `${ev.results[i][0]?.transcript ?? ''} `
      }
      talkTranscript.current = text.replace(/\s+/g, ' ').trim()
      setHeard(talkTranscript.current)
    }
    rec.onerror = (ev) => {
      setListening(false)
      talkShouldSend.current = false
      if (ev.error === 'not-allowed') setStatus('Microphone permission denied')
      else if (ev.error !== 'aborted' && ev.error !== 'no-speech') {
        setStatus(`Voice input stopped: ${ev.error ?? 'unknown'}`)
      }
    }
    rec.onend = () => {
      if (talkGen.current !== gen) return
      setListening(false)
      const transcript = talkTranscript.current
      const shouldSend = talkShouldSend.current
      talkShouldSend.current = false
      talkTranscript.current = ''
      if (shouldSend && transcript) void send(transcript, { speak: true })
    }
    try {
      rec.start()
      setListening(true)
      setStatus('Listening… release to send')
    } catch {
      setListening(false)
      setStatus('Could not start the microphone')
    }
  }

  function stopTalk() {
    talkShouldSend.current = true
    try {
      recognitionRef.current?.stop()
    } catch {
      setListening(false)
    }
  }

  async function raise(turnId: string) {
    if (!activeId || raising) return
    const caseId = activeId
    setRaising(turnId)
    try {
      const result = await raiseExpoTicket(caseId, turnId)
      acceptRef.current(result.conversation)
      setStatus(`Ticket ${result.ticket_id} is open`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not raise a ticket')
    } finally {
      setRaising(null)
    }
  }

  const active = cases.find((item) => item.id === activeId) ?? null
  const phase = listening ? 'Listening…' : speaking ? 'Speaking…' : activePending ? 'Thinking…' : ''
  const placeholder = phase || 'Describe the fixture and what it is doing'

  return (
    <div className="desk">
      <aside className="desk-queue">
        <button type="button" className="brand-home desk-brand" onClick={onHome}>
          <div className="brand-mark">Prism</div>
          <div className="brand-sub">Expo desk</div>
        </button>
        <button type="button" className="btn btn-primary desk-new" onClick={() => void openNew()}>
          New case
        </button>
        {warmNote && <p className="desk-note">{warmNote}</p>}
        <p className="section-label">Queue</p>
        <div className="desk-queue-list" role="list">
          {cases.length === 0 && <p className="desk-note">No cases yet.</p>}
          {cases.map((item) => (
            <button
              key={item.id}
              type="button"
              role="listitem"
              className={`desk-case-link${item.id === activeId ? ' is-active' : ''}`}
              onClick={() => void openCase(item.id)}
            >
              <span className="desk-case-title">{item.title}</span>
              <span className={`desk-pill desk-pill-${item.pending || thinking[item.id] ? 'thinking' : item.status}`}>
                {STATUS_LABEL[item.pending || thinking[item.id] ? 'thinking' : item.status] ?? item.status}
              </span>
              <span className="desk-case-preview">{item.preview}</span>
            </button>
          ))}
        </div>
        <div className="desk-floor">
          <p className="section-label">Confidence floor</p>
          {config ? (
            <>
              <p className="desk-floor-value">{config.confidence_threshold}</p>
              <p className="desk-note">
                Below {config.confidence_threshold}, the desk does not guess. It offers a ticket. Set in{' '}
                {config.source}.
              </p>
            </>
          ) : (
            <p className="desk-note">The floor loads from expo/desk_config.json.</p>
          )}
        </div>
        <div className="desk-floor">
          <p className="section-label">Voice</p>
          <p className="desk-note">{FULL_DUPLEX_GAP}</p>
          {!canListen && (
            <p className="desk-note">This browser has no speech recognizer, so Talk cannot hear you. Typed questions still work.</p>
          )}
          {!canSpeak && (
            <p className="desk-note">This browser will not speak replies. The text still appears on the case.</p>
          )}
        </div>
      </aside>

      <section className="desk-sheet" aria-label="Support case">
        <header className="desk-sheet-bar">
          <div>
            <p className="section-label">Case</p>
            <h1>{active?.title ?? 'New case'}</h1>
          </div>
          <span className={`desk-pill desk-pill-${activePending ? 'thinking' : active?.status ?? 'open'}`}>
            {STATUS_LABEL[activePending ? 'thinking' : active?.status ?? 'open'] ?? 'Open'}
          </span>
        </header>

        <div className="desk-log" ref={sheetRef} aria-live="polite" aria-busy={activePending}>
          {turns.length === 0 && !activePending && (
            <div className="desk-empty">
              <h2>The desk is clear.</h2>
              <p>Ask about a fixture, a part, or a warranty step. The reply stays on this case.</p>
              <div className="suggestions">
                {PROMPTS.map((prompt) => (
                  <button key={prompt} type="button" className="suggestion" onClick={() => void send(prompt)}>
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((turn) => (
            <article key={turn.id} className={`desk-entry ${turn.role === 'user' ? 'customer' : 'specialist'}`}>
              <header>
                <span className="who">{turn.role === 'user' ? 'Customer' : 'Expo desk'}</span>
                <time dateTime={turn.at}>{formatWhen(turn.at)}</time>
              </header>
              <p>{turn.text}</p>
              {turn.role === 'support' && (
                <div className="desk-meta">
                  {turn.confidence && (
                    <span className={`chip conf ${confidenceTone(turn.confidence)}`}>{turn.confidence} confidence</span>
                  )}
                  {turn.cached && <span className="chip">Cached</span>}
                  {turn.ingested && <span className="chip">In the Expo index</span>}
                  {turn.used_manuals && <span className="chip">Manuals</span>}
                </div>
              )}
              {turn.sources && turn.sources.length > 0 && (
                <ul className="desk-sources">
                  {turn.sources.map((source) => (
                    <li key={source.source_url || source.title}>{source.title}</li>
                  ))}
                </ul>
              )}
              {turn.offer_ticket && !turn.ticket_id && (
                <button
                  type="button"
                  className="btn btn-primary desk-ticket"
                  disabled={raising === turn.id}
                  onClick={() => void raise(turn.id)}
                >
                  {raising === turn.id ? 'Raising…' : 'Raise a ticket'}
                </button>
              )}
              {turn.ticket_id && <p className="desk-ticket-id">Ticket {turn.ticket_id}</p>}
            </article>
          ))}
          {activePending && (
            <article className="desk-entry thinking">
              <header>
                <span className="who">Expo desk</span>
                <span>Thinking</span>
              </header>
              <p className="desk-thinking" role="status">
                <span className="desk-thinking-mark" aria-hidden="true" />
                Reading the manuals…
              </p>
            </article>
          )}
        </div>

        <form
          className="desk-reply"
          method="post"
          action="#"
          onSubmit={(event) => {
            event.preventDefault()
            void send(draft)
          }}
        >
          <label className="sr-only" htmlFor="desk-question">
            Question for this case
          </label>
          <textarea
            id="desk-question"
            value={listening ? heard || draft : draft}
            rows={3}
            placeholder={placeholder}
            disabled={activePending}
            onChange={(event) => {
              if (!listening) setDraft(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send(draft)
              }
            }}
          />
          <div className="desk-reply-row">
            <p className="desk-note">{phase || status}</p>
            <div className="desk-reply-actions">
              <button
                type="button"
                className={`desk-talk${listening ? ' is-live' : ''}${speaking ? ' is-speaking' : ''}`}
                aria-pressed={listening || speaking}
                aria-label={listening ? 'Release to send' : speaking ? 'Stop speaking' : 'Hold to talk'}
                disabled={!canListen || activePending}
                onPointerDown={(event) => {
                  event.preventDefault()
                  if (speaking) stopSpeaking()
                  event.currentTarget.setPointerCapture(event.pointerId)
                  startTalk()
                }}
                onPointerUp={(event) => {
                  event.preventDefault()
                  stopTalk()
                }}
                onPointerCancel={() => stopTalk()}
                onKeyDown={(event) => {
                  if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
                    event.preventDefault()
                    startTalk()
                  }
                }}
                onKeyUp={(event) => {
                  if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault()
                    stopTalk()
                  }
                }}
              >
                <span />
                <span />
                <span />
                <span />
              </button>
              <button type="submit" className="btn btn-primary" disabled={activePending || listening || !draft.trim()}>
                Send
              </button>
            </div>
          </div>
          <p className="sr-only" role="status">
            {phase || status}
          </p>
        </form>
      </section>
    </div>
  )
}
