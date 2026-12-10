/** Browser-only voice helpers. Recognition and synthesis stay off the GPU. */

/**
 * Silence before an utterance is sent.
 * The 675 ms path is this pause plus speaking sentence 0 on the next turn.
 * Do not raise it, and do not hold the first sentence for the rest of the reply.
 */
export const ENDPOINT_MS = 450

/** Reports onstart. It must not run before speechSynthesis.speak. */
export const FIRST_WORD_MARK_MS = 200

export const LISTEN_RESTART_MS = 180

/** Measure the speaker leak before any barge-in gate is armed. */
export const VAD_ARM_MS = 280

/**
 * Sustained speech at 60 fps, about 270 ms.
 * A click or a brief noise burst is shorter than this and must not stop her.
 */
export const VAD_HOT_FRAMES = 16

/**
 * Quiet frames that abandon a burst.
 * A gap between syllables is shorter, so real speech still adds up.
 */
export const VAD_CALM_RESET = 8

/** Quiet speech from across the room still counts as heard. */
export const PLAYBACK_HEARD_RMS = 0.02

/** Lowest gate. Hold-to-talk is close to the mouth only sometimes, so a distant voice still counts. */
export const VAD_GATE_MIN = 0.055

/** Added to the measured floor. Kept small so a slow phrase is not treated as room noise. */
export const VAD_GATE_MARGIN = 0.035

/** The gate stays above the floor, without requiring speech at twice that floor. */
export const VAD_GATE_RATIO = 1.45

/**
 * Slightly under the engine default so neural voices stay conversational
 * instead of clipped and machine-fast.
 */
export const SPEECH_RATE = 0.94

/** Soften pitch a touch for less desktop-robot timbre. */
export const SPEECH_PITCH = 0.98

export const SPEECH_VOLUME = 1

/**
 * Chrome drops speak() in the same turn as cancel().
 * This gap is only used when the queue was busy. An idle queue speaks immediately.
 */
export const SPEAK_START_MS = 40

export function playbackGate(floor: number): number {
  const baseline = Number.isFinite(floor) ? Math.max(0, floor) : 0.02
  return Math.max(VAD_GATE_MIN, baseline + VAD_GATE_MARGIN, baseline * VAD_GATE_RATIO)
}

export function playbackIsAudible(rms: number): boolean {
  return Number.isFinite(rms) && rms >= PLAYBACK_HEARD_RMS
}

export function speakDelayMs(queueBusy: boolean): number {
  return queueBusy ? SPEAK_START_MS : 0
}

export function speakingProsody(): { rate: number; pitch: number; volume: number } {
  return { rate: SPEECH_RATE, pitch: SPEECH_PITCH, volume: SPEECH_VOLUME }
}

export type PlaybackMeter = {
  floor: number
  hot: number
  calm: number
}

export function freshPlaybackMeter(): PlaybackMeter {
  return { floor: 0.01, hot: 0, calm: 0 }
}

/** The arm window only measures speaker leak. It does not stop playback. */
export function armPlaybackMeter(meter: PlaybackMeter, rms: number): void {
  if (Number.isFinite(rms)) meter.floor = Math.max(meter.floor, rms)
}

/** True only after enough frames in a row sit well above the measured floor. */
export function samplePlaybackMeter(meter: PlaybackMeter, rms: number): boolean {
  if (Number.isFinite(rms) && rms > playbackGate(meter.floor)) {
    meter.hot += 1
    meter.calm = 0
    return meter.hot >= VAD_HOT_FRAMES
  }
  meter.calm += 1
  if (meter.calm >= VAD_CALM_RESET) meter.hot = 0
  return false
}

export function isClearSpeech(transcript: string): boolean {
  const words = transcript
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/gi, ''))
    .filter((word) => word.length >= 2 && /[a-z]/i.test(word))
  if (words.length >= 2) return true
  return words.length === 1 && words[0].length >= 4
}

export function isSpokenEcho(heard: string, spoken: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
  const heardNorm = norm(heard)
  const spokenNorm = norm(spoken)
  if (!heardNorm) return true
  if (!spokenNorm) return false
  if (spokenNorm.includes(heardNorm)) return true
  const heardWords = heardNorm.split(' ').filter((word) => word.length >= 3)
  if (heardWords.length === 0) return true
  const spokenWords = new Set(spokenNorm.split(' '))
  const novel = heardWords.filter((word) => !spokenWords.has(word))
  if (novel.length === 0) return true
  // One substituted word inside a long echo is still her voice.
  if (novel.length === 1 && heardWords.length >= 5) return true
  // Several words she did not say are a different sentence.
  if (novel.length >= 2) return false
  // A short command such as "stop" is him.
  if (novel.length === 1 && novel[0].length >= 4 && heardWords.length <= 3) return false
  return true
}

/**
 * Real speech interrupts. Empty audio, echo of the reply, and brief noise do not.
 * The same rule decides when his own utterance is ready to send.
 */
export function shouldStopForSpeech(heard: string, spoken: string): boolean {
  if (!isClearSpeech(heard)) return false
  return !isSpokenEcho(heard, spoken)
}

export function shouldEndUtterance(heard: string, spoken: string): boolean {
  return shouldStopForSpeech(heard, spoken)
}

export type EndpointDecision = 'wait' | 'commit'

/**
 * Recognition ending is not silence. Empty audio, echo, and brief noise never commit.
 * A real sentence commits only after ENDPOINT_MS of quiet.
 */
export function endpointDecision(input: {
  heard: string
  spoken: string
  recognitionEnded: boolean
  silenceMs: number
}): EndpointDecision {
  if (!shouldEndUtterance(input.heard, input.spoken)) return 'wait'
  // onend passes silenceMs 0. That restart is not his pause, so it does not commit.
  if (input.recognitionEnded && input.silenceMs < ENDPOINT_MS) return 'wait'
  if (input.silenceMs < ENDPOINT_MS) return 'wait'
  return 'commit'
}

export type SpeechResultRow = {
  0?: { transcript?: string }
  isFinal?: boolean
}

export type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((ev: { results: ArrayLike<SpeechResultRow> }) => void) | null
  onerror: ((ev: { error?: string }) => void) | null
  onend: (() => void) | null
  grammars?: { addFromString: (src: string, weight: number) => void } | null
  start: () => void
  stop: () => void
  abort: () => void
}

export function speechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike
    webkitSpeechRecognition?: new () => SpeechRecognitionLike
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function splitSentences(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const parts = clean.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g)
  const sentences = (parts ?? [clean]).map((part) => part.trim()).filter(Boolean)
  return sentences.length > 0 ? sentences : [clean]
}

/** Sentences that are safe to speak. The unfinished tail waits until the reply is done. */
export function completeSentences(text: string, finished: boolean): string[] {
  const parts = splitSentences(text)
  if (parts.length === 0) return []
  if (finished) return parts
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (/[.!?]["')\]]*$/.test(trimmed)) return parts
  return parts.slice(0, -1)
}

/** Sentences not already queued. A shorter prefix is the typewriter catching up, not new speech. */
export function unsentSentences(queued: string, text: string, finished: boolean): string[] {
  const spoken = queued.replace(/\s+/g, ' ').trim()
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (spoken && (spoken === clean || spoken.startsWith(clean))) return []
  const ready = completeSentences(clean, finished)
  if (!spoken) return ready
  if (!clean.startsWith(spoken)) return completeSentences(clean, true)
  const pending: string[] = []
  let acc = ''
  for (const part of ready) {
    acc = `${acc} ${part}`.trim()
    if (spoken.startsWith(acc)) continue
    pending.push(part)
  }
  return pending
}

/** The recognizer hears the fixture under another spelling. Keep the real word. */
const FIXTURE_MISHEARS: Array<[RegExp, string]> = [
  [/\bnoomies\b/gi, 'Numis'],
  [/\bnoomie\b/gi, 'Numi'],
  [/\bnoomi\b/gi, 'Numi'],
  [/\bnumie\b/gi, 'Numi'],
  [/\bnuumi\b/gi, 'Numi'],
  [/\bnewme\b/gi, 'Numi'],
  [/\bblaydes\b/gi, 'Blades'],
  [/\bblayde\b/gi, 'Blade'],
  [/\bblaid\b/gi, 'Blade'],
  [/\bwounds\b/gi, 'wands'],
  [/\bwound\b/gi, 'wand'],
]

export function hearFixtureWords(text: string): string {
  let line = text || ''
  for (const [pattern, next] of FIXTURE_MISHEARS) {
    line = line.replace(pattern, next)
  }
  return line
}

export function transcriptOf(results: ArrayLike<SpeechResultRow>): string {
  let text = ''
  for (let i = 0; i < results.length; i++) {
    text += `${results[i]?.[0]?.transcript ?? ''} `
  }
  return hearFixtureWords(text.replace(/\s+/g, ' ').trim())
}

export type VoiceChoice = {
  lang: string
  localService?: boolean
  name?: string
}

const WARM_VOICE = /natural|neural|online|aria|jenny|guy|sonia|libby|neerja|natasha|davis|sara|michelle|andrew|emma|ryan/
const FLAT_VOICE = /david|zira|mark|hazel|george|heera|ravi|sam/

/** Higher is less like a classic desktop robot voice. */
export function voiceWarmth(voice: VoiceChoice): number {
  const name = (voice.name || '').toLowerCase()
  const lang = (voice.lang || '').toLowerCase()
  let score = voice.localService ? 20 : 0
  if (/natural|neural/.test(name)) score += 80
  if (/online/.test(name)) score += 24
  if (WARM_VOICE.test(name)) score += 16
  if (FLAT_VOICE.test(name) && !/natural|neural/.test(name)) score -= 40
  if (lang === 'en-in') score += 8
  else if (lang.startsWith('en-gb') || lang.startsWith('en-us')) score += 6
  else if (lang.startsWith('en')) score += 1
  return score
}

/**
 * Prefer a natural/neural English voice even when a flat local voice is present.
 * Robotic desktop voices are worse than a short wait for Natural voices.
 */
export function chooseEnglishVoice<T extends VoiceChoice>(voices: readonly T[]): T | null {
  const english = voices.filter((voice) => voice.lang.toLowerCase().startsWith('en'))
  if (!english.length) return null
  const natural = english.filter((voice) => /natural|neural/i.test(voice.name || ''))
  const pool = natural.length > 0 ? natural : english
  return [...pool].sort((left, right) => voiceWarmth(right) - voiceWarmth(left) || (left.name || '').localeCompare(right.name || ''))[0]
}

/** Speak the lead once. The line-broken steps after a blank line are the same instructions again. */
export function spokenLead(text: string): string {
  const lead = (text || '').split(/\n\n+/)[0] || ''
  return lead.replace(/\s+/g, ' ').trim() || (text || '').replace(/\s+/g, ' ').trim()
}

/**
 * Shape the lead for Kokoro. Split glued words, pause between phrases,
 * and separate short words it slurs, such as "can open a".
 */
export function kokoroSpeech(text: string): string {
  let line = (text || '').replace(/\s+/g, ' ').trim()
  if (!line) return ''
  line = line.replace(/([a-z])([A-Z])/g, '$1 $2')
  line = line.replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
  line = line.replace(/\bgonna\b/gi, 'going to').replace(/\bwanna\b/gi, 'want to')
  line = line.replace(/\bcan\s+(open|raise|file|use|see|get|make|take|read|hold|clean)\b/gi, 'can, $1')
  line = line.replace(/\b(open|raise|file|use|see|get|make|take|read|hold|clean)\s+(a|an)\b/gi, '$1, $2')
  line = line.replace(/\s+(and|but|so|then)\s+/gi, ', $1 ')
  line = line.replace(/\s+,/g, ',').replace(/,{2,}/g, ',').replace(/\s{2,}/g, ' ').trim()
  return line
}

export function pickEnglishVoice(): SpeechSynthesisVoice | null {
  return chooseEnglishVoice(window.speechSynthesis?.getVoices() ?? [])
}
