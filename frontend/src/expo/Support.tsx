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
import {
  ENDPOINT_MS,
  pickEnglishVoice,
  speechRecognitionCtor,
  splitSentences,
  transcriptOf,
  type SpeechRecognitionLike,
} from './liveVoice'

type Props = {
  warmNote?: string | null
  onHome: () => void
}

const PROMPTS = [
  'The Blade spray is weak. What should I check first?',
  'How do I seat the Sensate faucet?',
  'The Numi seat is not heating.',
]

const STATUS_LABEL: Record<string, string> = {
  thinking: 'Thinking',
  open: 'Open',
  answered: 'Answered',
  offer: 'Ticket offered',
  ticket: 'Ticket open',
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
  const [live, setLive] = useState(false)
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [heard, setHeard] = useState('')
  const [firstWordMs, setFirstWordMs] = useState<number | null>(null)
  const [raising, setRaising] = useState<string | null>(null)
  const [canListen, setCanListen] = useState(false)
  const [canSpeak, setCanSpeak] = useState(false)

  const activeIdRef = useRef<string | null>(null)
  const revisions = useRef<Record<string, number>>({})
  const bodies = useRef<Record<string, ExpoCase>>({})
  const acceptRef = useRef<(conv: ExpoCase) => void>(() => {})
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const listenEpoch = useRef(0)
  const speakToken = useRef(0)
  const liveRef = useRef(false)
  const speakingRef = useRef(false)
  const thinkingRef = useRef<Record<string, boolean>>({})
  const talkTranscript = useRef('')
  const endpointTimer = useRef<number | null>(null)
  const queuedRef = useRef<{ message: string; startedAt: number } | null>(null)
  const vadStop = useRef<(() => void) | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const beginListenRef = useRef<() => void>(() => {})
  const sendRef = useRef<(text: string, options?: { speak?: boolean; startedAt?: number }) => void>(() => {})

  useEffect(() => {
    setCanListen(speechRecognitionCtor() !== null)
    setCanSpeak(typeof window.speechSynthesis !== 'undefined')
    window.speechSynthesis?.getVoices()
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

  function stopVad() {
    vadStop.current?.()
    vadStop.current = null
  }

  function clearEndpoint() {
    if (endpointTimer.current !== null) {
      window.clearTimeout(endpointTimer.current)
      endpointTimer.current = null
    }
  }

  function pauseListen() {
    listenEpoch.current += 1
    clearEndpoint()
    try {
      recognitionRef.current?.abort()
    } catch {
      /* ignore */
    }
    recognitionRef.current = null
    setListening(false)
  }

  function stopSpeakingNow() {
    speakToken.current += 1
    window.speechSynthesis?.cancel()
    speakingRef.current = false
    setSpeaking(false)
    stopVad()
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
      liveRef.current = false
      listenEpoch.current += 1
      speakToken.current += 1
      clearEndpoint()
      try {
        recognitionRef.current?.abort()
      } catch {
        /* ignore */
      }
      vadStop.current?.()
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

  function finishSpeaking(token: number) {
    if (speakToken.current !== token) return
    speakingRef.current = false
    setSpeaking(false)
    stopVad()
    if (liveRef.current) beginListenRef.current()
  }

  function speakReply(text: string, startedAt: number, token: number) {
    if (token !== speakToken.current) return
    if (!window.speechSynthesis) return
    const parts = splitSentences(text)
    if (parts.length === 0) return
    pauseListen()
    speakingRef.current = true
    setSpeaking(true)
    window.speechSynthesis.cancel()
    const voice = pickEnglishVoice()
    let marked = false
    const mark = (at: number) => {
      if (marked || token !== speakToken.current) return
      marked = true
      const ms = Math.max(0, Math.round(at - startedAt))
      setFirstWordMs(ms)
      setStatus(`First spoken word in ${ms} ms`)
    }
    const utters = parts.map((sentence, index) => {
      const utter = new SpeechSynthesisUtterance(sentence)
      utter.lang = 'en-IN'
      utter.rate = 1
      if (voice) utter.voice = voice
      if (index === 0) {
        utter.onstart = () => {
          const at = performance.now()
          window.setTimeout(() => mark(at), 200)
          void startVad(token)
        }
        utter.onboundary = (ev) => {
          if (ev.name === 'word') mark(performance.now())
        }
      }
      if (index === parts.length - 1) {
        utter.onend = () => finishSpeaking(token)
        utter.onerror = () => finishSpeaking(token)
      }
      return utter
    })
    window.setTimeout(() => {
      if (token !== speakToken.current) return
      window.speechSynthesis.resume()
      for (const utter of utters) window.speechSynthesis.speak(utter)
    }, 0)
  }

  async function startVad(token: number) {
    stopVad()
    if (!navigator.mediaDevices?.getUserMedia) return
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      return
    }
    if (!speakingRef.current || speakToken.current !== token) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    const ctx = new AudioContext()
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume()
      } catch {
        /* ignore */
      }
    }
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    source.connect(analyser)
    const bins = new Float32Array(analyser.fftSize)
    let floor = 0.01
    let hot = 0
    let calm = 0
    const opened = performance.now()
    let raf = 0
    let stopped = false
    const shutdown = () => {
      if (stopped) return
      stopped = true
      window.cancelAnimationFrame(raf)
      stream.getTracks().forEach((track) => track.stop())
      void ctx.close()
      if (vadStop.current === shutdown) vadStop.current = null
    }
    vadStop.current = shutdown
    const tick = () => {
      if (stopped) return
      analyser.getFloatTimeDomainData(bins)
      let sum = 0
      for (let i = 0; i < bins.length; i++) sum += bins[i] * bins[i]
      const rms = Math.sqrt(sum / bins.length)
      if (performance.now() - opened < 220) {
        floor = Math.max(floor, rms)
        raf = window.requestAnimationFrame(tick)
        return
      }
      const gate = Math.max(0.05, floor * 3)
      if (rms > gate) {
        hot += 1
        calm = 0
        if (hot >= 6) {
          shutdown()
          if (speakToken.current === token) interruptReply()
          return
        }
      } else {
        calm += 1
        if (calm > 2) hot = 0
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
  }

  function interruptReply() {
    stopSpeakingNow()
    setStatus('Interrupted. Listening…')
    if (liveRef.current) beginListenRef.current()
  }

  function beginListen() {
    if (!liveRef.current || speakingRef.current) return
    const Ctor = speechRecognitionCtor()
    if (!Ctor) return
    pauseListen()
    const epoch = listenEpoch.current
    talkTranscript.current = ''
    let voicedAt = performance.now()
    const rec = new Ctor()
    recognitionRef.current = rec
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-IN'
    const schedule = () => {
      clearEndpoint()
      endpointTimer.current = window.setTimeout(() => {
        if (listenEpoch.current !== epoch) return
        const text = talkTranscript.current.trim()
        if (text.length < 2) return
        talkTranscript.current = ''
        setHeard('')
        sendRef.current(text, { speak: true, startedAt: voicedAt })
      }, ENDPOINT_MS)
    }
    rec.onresult = (ev) => {
      if (listenEpoch.current !== epoch) return
      const text = transcriptOf(ev.results)
      talkTranscript.current = text
      voicedAt = performance.now()
      setHeard(text)
      if (text.length >= 2) schedule()
    }
    rec.onerror = (ev) => {
      if (listenEpoch.current !== epoch) return
      if (ev.error === 'not-allowed') {
        liveRef.current = false
        setLive(false)
        setListening(false)
        setStatus('Microphone permission denied')
        return
      }
      if (ev.error && ev.error !== 'aborted' && ev.error !== 'no-speech') {
        setStatus(`Voice input stopped: ${ev.error}`)
      }
    }
    rec.onend = () => {
      if (listenEpoch.current !== epoch) return
      setListening(false)
      if (!liveRef.current || speakingRef.current) return
      const pending = talkTranscript.current.trim()
      if (pending.length >= 2) {
        clearEndpoint()
        talkTranscript.current = ''
        setHeard('')
        sendRef.current(pending, { speak: true, startedAt: voicedAt })
        return
      }
      window.setTimeout(() => {
        if (listenEpoch.current !== epoch) return
        if (liveRef.current && !speakingRef.current) beginListenRef.current()
      }, 180)
    }
    try {
      rec.start()
      setListening(true)
      setStatus('Listening… pause to send')
    } catch {
      setListening(false)
      setStatus('Could not start the microphone')
    }
  }

  beginListenRef.current = beginListen

  function markThinking(id: string, value: boolean) {
    setThinking((prev) => {
      const next = { ...prev, [id]: value }
      thinkingRef.current = next
      return next
    })
  }

  async function send(text: string, options?: { speak?: boolean; startedAt?: number }) {
    const message = text.trim()
    if (!message) return
    clearEndpoint()
    const startedAt = options?.startedAt ?? performance.now()
    let caseId = activeIdRef.current
    if (caseId && thinkingRef.current[caseId]) {
      if (options?.speak) {
        queuedRef.current = { message, startedAt }
        stopSpeakingNow()
      }
      return
    }
    const token = ++speakToken.current
    window.speechSynthesis?.cancel()
    speakingRef.current = false
    setSpeaking(false)
    stopVad()
    pauseListen()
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
        if (liveRef.current) beginListenRef.current()
        return
      }
    }
    const sentId = caseId
    markThinking(sentId, true)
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
      if (speakToken.current === token) {
        if (result.turn.cached) setStatus('Answered from the frequent-question cache')
        else if (result.turn.offer_ticket) setStatus('Below the confidence floor. No repair fact was stated.')
        else setStatus('Answered from the manuals')
      }
      if (options?.speak && activeIdRef.current === sentId && speakToken.current === token) {
        speakReply(result.turn.text, startedAt, token)
      }
    } catch (err) {
      if (speakToken.current === token) {
        setStatus(err instanceof Error ? err.message : 'The desk could not finish')
      }
    } finally {
      markThinking(sentId, false)
      const queued = queuedRef.current
      queuedRef.current = null
      if (queued && liveRef.current) {
        void sendRef.current(queued.message, { speak: true, startedAt: queued.startedAt })
      } else if (liveRef.current && !speakingRef.current && speakToken.current === token) {
        beginListenRef.current()
      }
    }
  }

  sendRef.current = (text, options) => {
    void send(text, options)
  }

  function startLive() {
    if (!speechRecognitionCtor()) {
      setStatus('This browser has no speech recognizer. Type the question instead.')
      return
    }
    const unlock = new SpeechSynthesisUtterance(' ')
    unlock.volume = 0
    window.speechSynthesis?.resume()
    window.speechSynthesis?.speak(unlock)
    window.speechSynthesis?.getVoices()
    liveRef.current = true
    setLive(true)
    beginListen()
  }

  function stopLive() {
    liveRef.current = false
    setLive(false)
    queuedRef.current = null
    stopSpeakingNow()
    pauseListen()
    talkTranscript.current = ''
    setHeard('')
    setStatus('Live voice is off.')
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
  const phase = listening ? 'Listening… pause to send' : speaking ? 'Speaking… talk to interrupt' : activePending ? 'Thinking…' : ''
  const placeholder = phase || 'Describe the fixture and what it is doing'
  const composer = listening ? heard || draft : draft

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
          <p className="desk-note">
            Live voice uses this browser's microphone and speakers, so it stays off the showfloor card. Speak,
            then pause. The desk answers from the first sentence. Speak over it to interrupt.
          </p>
          {firstWordMs !== null && (
            <p className="desk-note" data-first-word-ms={firstWordMs}>
              First spoken word in {firstWordMs} ms.
            </p>
          )}
          {!canListen && (
            <p className="desk-note">This browser has no speech recognizer. Typed questions still work.</p>
          )}
          {!canSpeak && <p className="desk-note">This browser will not speak replies. The text still appears on the case.</p>}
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
          onSubmit={(event) => {
            event.preventDefault()
            void send(composer, { speak: live })
          }}
        >
          <label className="sr-only" htmlFor="desk-question">
            Question for this case
          </label>
          <textarea
            id="desk-question"
            value={composer}
            rows={3}
            placeholder={placeholder}
            disabled={activePending}
            onChange={(event) => {
              if (!listening) setDraft(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send(composer, { speak: live })
              }
            }}
          />
          <div className="desk-reply-row">
            <p className="desk-note">{phase || status}</p>
            <div className="desk-reply-actions">
              <button
                type="button"
                className={`desk-talk${listening ? ' is-live' : ''}${speaking ? ' is-speaking' : ''}`}
                aria-pressed={live || speaking}
                aria-label={speaking ? 'Interrupt the reply' : live ? 'Stop live voice' : 'Start live voice'}
                disabled={!canListen}
                onClick={() => {
                  if (speaking) interruptReply()
                  else if (live) stopLive()
                  else startLive()
                }}
              >
                <span />
                <span />
                <span />
                <span />
              </button>
              <button type="submit" className="btn btn-primary" disabled={activePending || !composer.trim()}>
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
