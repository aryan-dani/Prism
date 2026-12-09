import { useEffect, useRef, useState } from 'react'
import type { ExpoSource } from '../api'
import {
  askExpoCaseStream,
  createExpoCase,
  deleteAllExpoCases,
  deleteExpoCase,
  getExpoCase,
  listExpoCases,
  raiseExpoTicket,
  fetchManualPassage,
  manualFileUrl,
  renderExpoFormat,
  type ExpoCase,
  type ExpoTurn,
} from '../api'
import FormatPanel from '../mayhem/FormatPanel'
import AnswerView from './AnswerView'
import { readableFailure } from './failureText'
import { createLiveSpeech, type LiveSpeech } from './liveSpeech'
import { spokenLead } from './liveVoice'
import { manualDisplayName, readableManualText } from './manualLabels'
import PdfPreview from './PdfPreview'
import { caseRowCopy, caseStatusLabel } from './queueCopy'
import { EXPO_SUGGESTIONS } from './suggestions'

type Props = {
  warmNote?: string | null
  focusCaseId?: string | null
  onHome: () => void
  onReview: (ticketId?: string) => void
}

const FORMATS = [
  { id: 'prose', label: 'Prose' },
  { id: 'json', label: 'JSON' },
  { id: 'xml', label: 'XML' },
  { id: 'excel', label: 'Excel' },
  { id: 'email', label: 'Email' },
] as const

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

function isSafetyBoilerplate(text: string): boolean {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return true
  const hits = (flat.match(/WARNING:|Risk of personal injury|poison control|incinerate|dispose of batteries/gi) || [])
    .length
  const sentences = Math.max(1, (flat.match(/[.!?]/g) || []).length)
  return hits >= 1 && hits * 2 >= sentences
}

function clipContext(text: string, edge: 'before' | 'after', max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat || isSafetyBoilerplate(flat)) return ''
  const sentences = flat
    .split(/(?<=\.)\s+/)
    .filter((sentence) => sentence && !/WARNING:|Risk of personal injury|poison control/i.test(sentence))
  if (!sentences.length) return ''
  let clean = edge === 'before' ? sentences.slice(-2).join(' ') : sentences.slice(0, 2).join(' ')
  clean = clean.trim()
  if (!clean) return ''
  if (clean.length <= max) return clean
  if (edge === 'before') return `…${clean.slice(-max).trimStart()}`
  return `${clean.slice(0, max).trimEnd()}…`
}

function CitedPassage({ passage, highlight }: { passage: string; highlight: string }) {
  if (!highlight || !passage.includes(highlight)) {
    return <p className="manual-passage">{passage}</p>
  }
  const index = passage.indexOf(highlight)
  const before = clipContext(passage.slice(0, index), 'before')
  const after = clipContext(passage.slice(index + highlight.length), 'after')
  return (
    <div className="manual-cite-body">
      {before ? <p className="manual-context">{before}</p> : null}
      <p className="manual-hit">
        <mark>{highlight}</mark>
      </p>
      {after ? <p className="manual-context">{after}</p> : null}
    </div>
  )
}

function manualChip(source: { title?: string; source_url?: string }): string {
  return manualDisplayName(source)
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

function isTicketRequest(text: string): boolean {
  const heard = text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
  return /\b(raise|open|file|create)\b/.test(heard) && /\bticket\b/.test(heard)
}

export default function Support({ focusCaseId = null, onHome, onReview }: Props) {
  const [cases, setCases] = useState<ExpoCase[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [turns, setTurns] = useState<ExpoTurn[]>([])
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState('The desk is clear.')
  const [thinking, setThinking] = useState<Record<string, boolean>>({})
  const [live, setLive] = useState(false)
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [heard, setHeard] = useState('')
  const [firstWordMs, setFirstWordMs] = useState<number | null>(null)
  const [raising, setRaising] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [canListen, setCanListen] = useState(false)
  const [canSpeak, setCanSpeak] = useState(false)
  const [panel, setPanel] = useState<'case' | 'comms'>('case')
  const [awaitingToken, setAwaitingToken] = useState(false)
  const [formatView, setFormatView] = useState<{ turnId: string; format: string; content: string } | null>(null)
  const [formatBusy, setFormatBusy] = useState<string | null>(null)
  const [reader, setReader] = useState<{
    title: string
    passage: string
    highlight: string
    fileUrl: string
    showFile: boolean
  } | null>(null)

  const activeIdRef = useRef<string | null>(null)
  const revisions = useRef<Record<string, number>>({})
  const bodies = useRef<Record<string, ExpoCase>>({})
  const acceptRef = useRef<(conv: ExpoCase) => void>(() => {})
  const thinkingRef = useRef<Record<string, boolean>>({})
  const queuedRef = useRef<{ message: string; startedAt: number } | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const sendRef = useRef<(text: string, options?: { speak?: boolean; startedAt?: number }) => void>(() => {})
  const voiceLogRef = useRef<HTMLDivElement>(null)
  const raiseVoiceRef = useRef<(text: string, startedAt: number) => void>(() => {})
  const speechRef = useRef<LiveSpeech | null>(null)
  const streamingRef = useRef<Record<string, ExpoTurn | null>>({})
  const deletedRef = useRef<Set<string>>(new Set())
  const epochRef = useRef(0)
  const engagedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const speech = createLiveSpeech({
      onHeard: setHeard,
      onListening: setListening,
      onSpeaking: setSpeaking,
      onLive: setLive,
      onStatus: setStatus,
      onFirstWord: setFirstWordMs,
      onEndpoint: (text, startedAt) => {
        if (isTicketRequest(text)) {
          raiseVoiceRef.current(text, startedAt)
          return
        }
        sendRef.current(text, { speak: true, startedAt })
      },
    })
    speechRef.current = speech
    setCanListen(speech.canListen())
    setCanSpeak(speech.canSpeak())
    window.speechSynthesis?.getVoices()
    return () => {
      speech.dispose()
      speechRef.current = null
    }
  }, [])

  function remember(conv: ExpoCase) {
    if (deletedRef.current.has(conv.id)) return
    revisions.current[conv.id] = Math.max(revisions.current[conv.id] ?? 0, conv.revision ?? 0)
    if (conv.turns) bodies.current[conv.id] = conv
    setCases((prev) => {
      const summary: ExpoCase = { ...conv, turns: undefined }
      const rest = prev.filter((item) => item.id !== conv.id)
      return [summary, ...rest].sort((a, b) => ((a.updated_at || '') < (b.updated_at || '') ? 1 : -1))
    })
    const busy = Boolean(thinkingRef.current[conv.id] || streamingRef.current[conv.id])
    if (activeIdRef.current === conv.id && conv.turns && !busy) {
      setTurns(conv.turns)
    }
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
        const list = await listExpoCases()
        if (cancel) return
        setCases(list.conversations)
        for (const item of list.conversations) revisions.current[item.id] = item.revision ?? 0
        const first =
          (focusCaseId && list.conversations.find((item) => item.id === focusCaseId)) || list.conversations[0]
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
    }
  }, [focusCaseId])

  const activePending = Boolean(
    (activeId && thinking[activeId]) || cases.find((item) => item.id === activeId)?.pending,
  )

  useEffect(() => {
    if (!activeId || !activePending) return
    const id = activeId
    const timer = window.setInterval(() => {
      const epoch = epochRef.current
      void getExpoCase(id)
        .then((conv) => {
          if (epochRef.current !== epoch || deletedRef.current.has(id)) return
          acceptRef.current(conv)
        })
        .catch(() => undefined)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [activeId, activePending])

  useEffect(() => {
    const node = sheetRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [turns, activePending, activeId])

  useEffect(() => {
    const node = voiceLogRef.current
    if (!node || panel !== 'comms') return
    node.scrollTop = node.scrollHeight
  }, [turns, heard, panel, awaitingToken])

  useEffect(() => {
    if (panel !== 'comms') return
    const spaceDown = { current: false }
    const typing = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
    }
    const down = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || typing(event.target)) return
      event.preventDefault()
      if (spaceDown.current) return
      spaceDown.current = true
      speechRef.current?.hold()
    }
    const stopHold = () => {
      if (!spaceDown.current) return
      spaceDown.current = false
      speechRef.current?.release()
    }
    const up = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !spaceDown.current) return
      event.preventDefault()
      stopHold()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', stopHold)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', stopHold)
      stopHold()
    }
  }, [panel])

  function markThinking(id: string, value: boolean) {
    const next = { ...thinkingRef.current, [id]: value }
    thinkingRef.current = next
    setThinking(next)
  }

  async function send(text: string, options?: { speak?: boolean; startedAt?: number }) {
    const message = text.trim()
    if (!message) return
    const speech = speechRef.current
    speech?.clearEndpoint()
    const startedAt = options?.startedAt ?? performance.now()
    let caseId = activeIdRef.current
    if (caseId && thinkingRef.current[caseId]) {
      if (options?.speak) {
        queuedRef.current = { message, startedAt }
        speech?.cancelSpeech()
      }
      return
    }
    const armed = speech?.arm() ?? 0
    setDraft('')
    setHeard('')
    setStatus('Reading the manuals…')
    setAwaitingToken(true)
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
        setAwaitingToken(false)
        setStatus(readableFailure(err instanceof Error ? err.message : '', 'Could not open a case'))
        if (speech?.isLive()) speech.listen()
        return
      }
    }
    const sentId = caseId
    const userTurnId = `local-${crypto.randomUUID()}`
    const localId = `local-stream-${crypto.randomUUID()}`
    engagedRef.current.add(sentId)
    markThinking(sentId, true)
    streamingRef.current[sentId] = {
      id: localId,
      role: 'support',
      text: '',
      at: new Date().toISOString(),
    }
    if (activeIdRef.current === sentId) {
      setTurns((prev) => [
        ...prev,
        {
          id: userTurnId,
          role: 'user',
          text: message,
          at: new Date().toISOString(),
        },
      ])
    }
    let streamed = ''
    let announced = ''
    let audible = !options?.speak
    let settledSend = false
    let finalConversation: ExpoCase | null = null
    const publishSupport = (text: string) => {
      const partial: ExpoTurn = {
        id: localId,
        role: 'support',
        text,
        at: new Date().toISOString(),
      }
      streamingRef.current[sentId] = partial
      setAwaitingToken(false)
      if (activeIdRef.current === sentId) {
        setTurns((prev) => [...prev.filter((turn) => turn.id !== localId), partial])
      }
    }
    const releaseDesk = () => {
      streamingRef.current[sentId] = null
      setAwaitingToken(false)
      markThinking(sentId, false)
      const queued = queuedRef.current
      queuedRef.current = null
      if (queued && speech?.isLive()) {
        void sendRef.current(queued.message, { speak: true, startedAt: queued.startedAt })
      } else if (speech?.isLive() && !speech.isSpeaking() && speech.isArmed(armed)) {
        speech.listen()
      }
    }
    const reveal = () => {
      if (audible) return
      audible = true
      if (!finalConversation) {
        if (streamed) publishSupport(streamed)
        return
      }
      // remember() ignores turns while this case is still marked busy.
      streamingRef.current[sentId] = null
      markThinking(sentId, false)
      acceptRef.current(finalConversation)
      const last = [...finalConversation.turns].reverse().find((turn) => turn.role === 'support')
      if (speech?.isArmed(armed) ?? true) {
        setStatus(
          last?.offer_ticket
            ? 'The manuals do not cover that. You can raise a ticket.'
            : 'Answered from the manuals',
        )
      }
      if (settledSend) releaseDesk()
    }
    const announce = (full: string, finished: boolean) => {
      if (!options?.speak || activeIdRef.current !== sentId || !speech?.isArmed(armed)) return
      if (announced) return
      const clean = spokenLead(readableManualText(full))
      if (!clean) return
      const sentenceReady = clean.length >= 12 && /[.!?]["')\]]*$/.test(clean)
      if (!finished && !sentenceReady) return
      announced = clean
      speech.speak(clean, startedAt, armed, true, reveal)
    }
    const showToken = (next: string, replace = false) => {
      streamed = replace ? next : streamed + next
      if (!audible) return
      publishSupport(streamed)
    }
    try {
      const result = await askExpoCaseStream(sentId, message, {
        onToken: (delta) => {
          showToken(delta)
          announce(streamed, false)
        },
        onReplace: (text) => {
          showToken(text, true)
          announce(streamed, false)
        },
        onReady: (text) => announce(text, true),
      })
      epochRef.current += 1
      finalConversation = result.conversation
      announce(result.turn.text, true)
      if (!announced) reveal()
      if (audible) {
        streamingRef.current[sentId] = null
        markThinking(sentId, false)
        acceptRef.current(result.conversation)
        if (speech?.isArmed(armed) ?? true) {
          setStatus(result.turn.offer_ticket ? 'The manuals do not cover that. You can raise a ticket.' : 'Answered from the manuals')
        }
      }
    } catch (err) {
      epochRef.current += 1
      audible = true
      speech?.cancelSpeech()
      streamingRef.current[sentId] = null
      markThinking(sentId, false)
      const note = readableFailure(
        err instanceof Error ? err.message : '',
        'The desk could not finish that question. Please try again.',
      )
      if (speech?.isArmed(armed) ?? true) setStatus(note)
      if (activeIdRef.current === sentId) {
        setTurns((prev) => {
          const kept = prev.filter((turn) => turn.id !== localId && turn.text.trim() !== '')
          const hasUser = kept.some((turn) => turn.role === 'user' && turn.text === message)
          const withUser = hasUser
            ? kept
            : [
                ...kept,
                {
                  id: userTurnId,
                  role: 'user' as const,
                  text: message,
                  at: new Date().toISOString(),
                },
              ]
          if (withUser.some((turn) => turn.error && turn.text === note)) return withUser
          return [
            ...withUser,
            {
              id: `local-error-${crypto.randomUUID()}`,
              role: 'support' as const,
              text: note,
              at: new Date().toISOString(),
              error: true,
              no_answer: true,
            },
          ]
        })
        setCases((prev) =>
          prev.map((item) =>
            item.id === sentId ? { ...item, preview: note, status: 'open', pending: false } : item,
          ),
        )
      }
    } finally {
      // A voice reply stays on this case until playback starts. Releasing
      // earlier let the next question replace the hidden answer.
      const waitingForPlayback = Boolean(options?.speak && announced && !audible)
      settledSend = true
      if (!waitingForPlayback) releaseDesk()
    }
  }

  sendRef.current = (text, options) => {
    void send(text, options)
  }

  async function removeCase(id: string) {
    const snapshot = cases
    deletedRef.current.add(id)
    const remaining = cases.filter((item) => item.id !== id)
    setCases(remaining)
    delete bodies.current[id]
    try {
      await deleteExpoCase(id)
    } catch (err) {
      deletedRef.current.delete(id)
      setCases(snapshot)
      setStatus(err instanceof Error ? err.message : 'Could not delete that case')
      return
    }
    if (activeIdRef.current !== id) return
    streamingRef.current[id] = null
    const next = remaining[0]
    if (!next) {
      activeIdRef.current = null
      setActiveId(null)
      setTurns([])
      setFormatView(null)
      return
    }
    activeIdRef.current = next.id
    setActiveId(next.id)
    setFormatView(null)
    try {
      const full = await getExpoCase(next.id)
      acceptRef.current(full)
    } catch (err) {
      setTurns([])
      setStatus(err instanceof Error ? err.message : 'Could not open the next case')
    }
  }

  async function removeAllCases() {
    if (cases.length === 0 || clearing) return
    setClearing(true)
    setStatus('Clearing every case on the desk…')
    const snapshot = cases
    const ids = cases.map((item) => item.id)
    for (const id of ids) deletedRef.current.add(id)
    setCases([])
    activeIdRef.current = null
    setActiveId(null)
    setTurns([])
    setFormatView(null)
    setReader(null)
    bodies.current = {}
    try {
      const result = await deleteAllExpoCases()
      setStatus(
        result.count
          ? `Removed ${result.count} case${result.count === 1 ? '' : 's'} from the desk.`
          : 'The desk was already clear.',
      )
    } catch (err) {
      for (const id of ids) deletedRef.current.delete(id)
      setCases(snapshot)
      setStatus(err instanceof Error ? err.message : 'Could not clear the desk')
    } finally {
      setClearing(false)
    }
  }

  async function openFormat(turn: ExpoTurn, format: string) {
    if (!activeId || !turn.canonical) return
    if (format === 'prose' && formatView?.format === 'prose') {
      setFormatView(null)
      return
    }
    setFormatBusy(`${turn.id}:${format}`)
    try {
      const result = await renderExpoFormat(activeId, turn.id, format)
      if (result.binary) {
        const bytes = Uint8Array.from(atob(result.content), (char) => char.charCodeAt(0))
        const blob = new Blob([bytes], { type: result.mime })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = result.filename || 'prism_answer.xlsx'
        link.click()
        URL.revokeObjectURL(url)
        setFormatView({ turnId: turn.id, format: 'excel', content: result.filename || 'prism_answer.xlsx' })
      } else {
        setFormatView({ turnId: turn.id, format: result.format, content: result.content })
      }
      setStatus(`Showing the same answer as ${format}`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not render that format')
    } finally {
      setFormatBusy(null)
    }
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

  function closeReader() {
    setReader(null)
  }

  async function openManual(source: ExpoSource, hint: string) {
    let passage = source.passage || ''
    let highlight = source.highlight || ''
    // Refresh the English sentence the answer used so the PDF jumps to that line.
    try {
      const found = await fetchManualPassage(source.source_url, hint || passage || highlight)
      if (found.passage) passage = found.passage
      if (found.highlight) highlight = found.highlight
    } catch (err) {
      if (!passage) {
        setStatus(err instanceof Error ? err.message : 'That manual did not keep a cited passage.')
        return
      }
    }
    if (!passage || (highlight && !passage.includes(highlight))) {
      setStatus('That reply did not keep a cited passage from the manual.')
      return
    }
    setReader({
      title: manualChip(source),
      passage,
      highlight,
      fileUrl: manualFileUrl(source.source_url),
      showFile: source.source_url.toLowerCase().endsWith('.pdf'),
    })
  }

  raiseVoiceRef.current = (_text, startedAt) => {
    const speechNow = speechRef.current
    const armed = speechNow?.arm() ?? 0
    const say = (line: string) => speechNow?.speak(line, startedAt, armed, true)
    const caseId = activeIdRef.current
    const support = [...turns].reverse().find((turn) => turn.role === 'support' && !turn.error)
    if (!caseId || !support || support.id.startsWith('local')) {
      say('Ask a question on this case first. Then I can raise a ticket.')
      return
    }
    void raiseExpoTicket(caseId, support.id, true)
      .then((result) => {
        acceptRef.current(result.conversation)
        say(`Ticket ${result.ticket_id} is open. A specialist will follow up.`)
      })
      .catch((err: unknown) => {
        say(err instanceof Error ? err.message : 'I could not raise a ticket.')
      })
  }

  async function raise(turnId: string) {
    if (!activeId || raising) return
    const caseId = activeId
    setRaising(turnId)
    try {
      const result = await raiseExpoTicket(caseId, turnId, true)
      acceptRef.current(result.conversation)
      const detail = result.delivery?.detail
      setStatus(detail || `Ticket ${result.ticket_id} is in the local outbox. No email was sent.`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not raise a ticket')
    } finally {
      setRaising(null)
    }
  }

  const active = cases.find((item) => item.id === activeId) ?? null
  const voiceState: 'idle' | 'listening' | 'speaking' | 'interrupted' = speaking
    ? 'speaking'
    : live && status.startsWith('Interrupted')
      ? 'interrupted'
      : listening
        ? 'listening'
        : 'idle'
  const voiceLine =
    voiceState === 'speaking'
      ? 'Kuro is answering.'
      : voiceState === 'listening'
        ? 'Kuro is listening. Release to send.'
        : voiceState === 'interrupted'
          ? 'Kuro is ready again.'
          : awaitingToken
            ? 'Kuro is reading the manuals.'
            : 'Kuro is ready. Hold to talk.'
  const phase = listening
    ? 'Listening… release to send'
    : speaking
      ? 'Speaking… hold Talk to cut in'
      : awaitingToken
        ? 'Reading the manuals…'
        : ''
  const placeholder = phase || 'Describe the fixture and what it is doing'
  const composer = listening ? heard || draft : draft
  const speech = speechRef.current
  const activeCopy = active ? caseRowCopy(active) : null
  const latestSupport = [...turns].reverse().find((turn) => turn.role === 'support' && !turn.error && !turn.id.startsWith('local'))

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
        <button type="button" className="btn btn-ghost desk-switch" onClick={() => onReview()}>
          Review tickets
        </button>
        <div className="desk-queue-head">
          <p className="section-label">Queue</p>
          <button
            type="button"
            className="desk-clear-all"
            disabled={cases.length === 0 || clearing}
            onClick={() => void removeAllCases()}
          >
            {clearing ? 'Deleting…' : 'Delete all'}
          </button>
        </div>
        <div className="desk-queue-list" role="list">
          {cases.length === 0 && <p className="desk-note">No cases yet.</p>}
          {cases.map((item) => {
            const copy = caseRowCopy(item)
            const pending = Boolean(item.pending || thinking[item.id])
            const tone = pending ? 'thinking' : item.status
            return (
              <div key={item.id} className={`desk-case-row${item.id === activeId ? ' is-active' : ''}`} role="listitem">
                <button type="button" className="desk-case-link" onClick={() => void openCase(item.id)}>
                  <span className="desk-case-title">{copy.product}</span>
                  <span className={`desk-pill desk-pill-${tone}`}>
                    {caseStatusLabel(item.status, pending)}
                  </span>
                  <span className="desk-case-preview">{copy.problem}</span>
                  {copy.when ? <span className="desk-case-when">{copy.when} IST</span> : null}
                </button>
                <button
                  type="button"
                  className="desk-case-delete"
                  aria-label={`Delete ${copy.product}`}
                  onClick={() => void removeCase(item.id)}
                >
                  Delete
                </button>
              </div>
            )
          })}
        </div>
      </aside>

      <section className={`desk-sheet${panel === 'comms' ? ' is-comms' : ''}`} aria-label="Support case">
        <div className="desk-tabs" role="tablist" aria-label="Case and communications">
          <button
            type="button"
            role="tab"
            className={`desk-tab${panel === 'case' ? ' is-selected' : ''}`}
            aria-selected={panel === 'case'}
            onClick={() => setPanel('case')}
          >
            Case
          </button>
          <button
            type="button"
            role="tab"
            className={`desk-tab is-comms${panel === 'comms' ? ' is-selected' : ''}`}
            aria-selected={panel === 'comms'}
            onClick={() => setPanel('comms')}
          >
            Communications
          </button>
        </div>
        <header className="desk-sheet-bar">
          <div>
            <p className="section-label">Case</p>
            <h1>{activeCopy ? activeCopy.product : 'New case'}</h1>
            {activeCopy ? <p className="desk-sheet-sub">{activeCopy.problem}</p> : null}
          </div>
          <span className={`desk-pill desk-pill-${activePending ? 'thinking' : active?.status ?? 'open'}`}>
            {caseStatusLabel(active?.status ?? 'open', activePending)}
          </span>
        </header>

        <div className="desk-log" ref={sheetRef} hidden={panel !== 'case'} aria-live="polite" aria-busy={awaitingToken}>
          {turns.length === 0 && !activePending && !(activeId && engagedRef.current.has(activeId)) && (
            <div className="desk-empty">
              <h2>The desk is clear.</h2>
              <p>Ask about a fixture, a part, or a warranty step. The reply stays on this case.</p>
              <div className="suggestions">
                {EXPO_SUGGESTIONS.map((prompt) => (
                  <button key={prompt} type="button" className="suggestion" onClick={() => void send(prompt)}>
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((turn) => (
            <article
              key={turn.id}
              className={`desk-entry ${turn.role === 'user' ? 'customer' : 'specialist'}${turn.error ? ' is-error' : ''}`}
            >
              <div className="desk-bubble">
              <header>
                <span className="who">{turn.role === 'user' ? 'Customer' : 'Expo desk'}</span>
                <time dateTime={turn.at}>{formatWhen(turn.at)}</time>
              </header>
              {turn.role === 'user' || turn.error ? (
                <p role={turn.error ? 'alert' : undefined}>{turn.text}</p>
              ) : (
                <AnswerView text={turn.text} canonical={turn.canonical} />
              )}
              {turn.role === 'support' && !turn.error && (
                <div className="desk-actions">
                  {turn.canonical && (
                    <div className="desk-segments" role="toolbar" aria-label="Same answer, five formats">
                      {FORMATS.map((fmt) => (
                        <button
                          key={fmt.id}
                          type="button"
                          className={`format-btn format-${fmt.id}${formatView?.turnId === turn.id && formatView.format === fmt.id ? ' is-active' : ''}`}
                          disabled={formatBusy !== null}
                          onClick={() => void openFormat(turn, fmt.id)}
                        >
                          {formatBusy === `${turn.id}:${fmt.id}` ? '…' : fmt.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="desk-action-meta">
                    {turn.sources?.map((source) => {
                      const label = manualChip(source)
                      if (!label || label.includes('expo://')) return null
                      return (
                        <button
                          type="button"
                          className="chip source"
                          key={source.source_url || label}
                          onClick={() => void openManual(source, turn.text)}
                        >
                          {label}
                        </button>
                      )
                    })}
                    {turn.confidence && (
                      <span className={`chip conf ${confidenceTone(turn.confidence)}`}>{turn.confidence} confidence</span>
                    )}
                    {!turn.ticket_id && (
                      <button
                        type="button"
                        className="desk-raise"
                        disabled={raising === turn.id}
                        onClick={() => void raise(turn.id)}
                      >
                        {raising === turn.id ? 'Raising…' : 'Raise a ticket'}
                      </button>
                    )}
                  </div>
                </div>
              )}
              {formatView?.turnId === turn.id && (
                <div className="thread-format">
                  <FormatPanel format={formatView.format} content={formatView.content} onClose={() => setFormatView(null)} />
                </div>
              )}
              {turn.ticket_id && turn.ticket_summary && (
                <div className="desk-handoff">
                  <p className="desk-ticket-id">Ticket {turn.ticket_id}</p>
                  <p className="desk-note">This summary is what the Kohler team receives.</p>
                  <dl className="desk-summary">
                    <dt>Product</dt>
                    <dd data-summary-product={turn.ticket_summary.product}>{turn.ticket_summary.product}</dd>
                    <dt>What failed</dt>
                    <dd>{turn.ticket_summary.failed}</dd>
                    <dt>Already tried</dt>
                    <dd>{turn.ticket_summary.tried}</dd>
                    <dt>Customer wants</dt>
                    <dd>{turn.ticket_summary.wants}</dd>
                  </dl>
                  <p className="desk-delivery" data-delivery-state={turn.ticket_delivery?.state || 'missing'} role="status">
                    {turn.ticket_delivery?.detail || 'Delivery state was not recorded. Do not treat this as sent.'}
                  </p>
                  <button type="button" className="desk-review-link" onClick={() => onReview(turn.ticket_id || undefined)}>
                    Open on the review page
                  </button>
                </div>
              )}
              {turn.ticket_id && !turn.ticket_summary && <p className="desk-ticket-id">Ticket {turn.ticket_id}</p>}
              </div>
            </article>
          ))}
          {awaitingToken && (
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

        <section
          className={`desk-comms is-${voiceState}`}
          hidden={panel !== 'comms'}
          role="tabpanel"
          aria-label="Communications"
        >
          <div className="voice-stage">
            <div className={`voice-orb is-${voiceState}`} aria-hidden="true">
              <span className="voice-orb-ring" />
              <span className="voice-orb-ring voice-orb-ring-outer" />
              <span className="voice-orb-core" />
            </div>
            <p className="kuro-name">Kuro</p>
            <p className="voice-status" role="status">
              {voiceLine}
            </p>
            <button
              type="button"
              className={`voice-talk desk-talk${listening ? ' is-live' : ''}${speaking ? ' is-speaking' : ''}${voiceState === 'interrupted' ? ' is-interrupted' : ''}`}
              aria-pressed={listening}
              aria-label="Hold to talk, release to send"
              disabled={!canListen}
              onPointerDown={(event) => {
                event.preventDefault()
                const node = event.currentTarget
                node.setPointerCapture(event.pointerId)
                speech?.hold()
              }}
              onPointerUp={() => speech?.release()}
              onPointerCancel={() => speech?.release()}
              onLostPointerCapture={() => speech?.release()}
              onContextMenu={(event) => event.preventDefault()}
            >
              {listening ? 'Release' : 'Hold to talk'}
            </button>
            <button
              type="button"
              className="desk-raise"
              disabled={!latestSupport || raising !== null}
              onClick={() => latestSupport && void raise(latestSupport.id)}
            >
              {raising && latestSupport && raising === latestSupport.id ? 'Raising…' : 'Raise a ticket'}
            </button>
            {heard.trim() ? <p className="voice-heard">{heard}</p> : null}
            <div className="voice-transcript" ref={voiceLogRef} aria-label="This case">
              {turns
                .filter((turn) => turn.text.trim())
                .map((turn) => (
                  <article key={turn.id} className={`voice-line ${turn.role === 'user' ? 'is-you' : 'is-desk'}`}>
                    <span className="who">{turn.role === 'user' ? 'You' : 'Kuro'}</span>
                    {turn.role === 'user' || turn.error ? (
                      <p>{turn.text}</p>
                    ) : (
                      <AnswerView text={turn.text} canonical={turn.canonical} />
                    )}
                    {turn.role === 'support' && !turn.error && turn.sources && turn.sources.length > 0 && (
                      <div className="desk-action-meta">
                        {turn.sources.map((source) => {
                          const label = manualChip(source)
                          if (!label || label.includes('expo://')) return null
                          return (
                            <button
                              type="button"
                              className="chip source"
                              key={source.source_url || label}
                              onClick={() => void openManual(source, turn.text)}
                            >
                              {label}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </article>
                ))}
              {awaitingToken && <p className="voice-empty">Reading the manuals…</p>}
              {turns.length === 0 && !heard.trim() && !awaitingToken && (
                <p className="voice-empty">Earlier turns on this case stay here. Hold Talk to add the next one.</p>
              )}
            </div>
            {firstWordMs !== null && (
              <p className="sr-only" data-first-word-ms={firstWordMs}>
                First spoken word in {firstWordMs} ms.
              </p>
            )}
            {!canListen && (
              <p className="voice-hint">This browser has no speech recognizer. Typed questions on the case still work.</p>
            )}
            {!canSpeak && <p className="voice-hint">This browser will not speak replies. The text still appears on the case.</p>}
          </div>
        </section>

        {reader && (
          <section className="manual-reader" aria-label={reader.title}>
            <header>
              <div className="manual-reader-heading">
                <p className="section-label">Source</p>
                <h2>{reader.title}</h2>
              </div>
              <div className="manual-reader-actions">
                {reader.showFile ? (
                  <a className="manual-download" href={reader.fileUrl} target="_blank" rel="noreferrer">
                    Download
                  </a>
                ) : null}
                <button type="button" className="manual-close" onClick={closeReader}>
                  Close
                </button>
              </div>
            </header>
            {reader.showFile ? (
              <PdfPreview fileUrl={reader.fileUrl} title={reader.title} highlight={reader.highlight} />
            ) : (
              <p className="desk-note">This source is not a PDF preview.</p>
            )}
            <div className="manual-cite">
              <p className="section-label">Cited passage</p>
              <CitedPassage passage={reader.passage} highlight={reader.highlight} />
            </div>
          </section>
        )}

        <form
          className="desk-reply"
          hidden={panel !== 'case'}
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
