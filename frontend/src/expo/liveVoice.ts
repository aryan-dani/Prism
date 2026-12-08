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
/** About 200 ms of input that is clearly louder than playback. */
export const VAD_HOT_FRAMES = 12

export function playbackGate(floor: number): number {
  const baseline = Number.isFinite(floor) ? Math.max(0, floor) : 0.02
  return Math.max(0.055, baseline + 0.045, baseline * 1.45)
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

/** True only after enough frames in a row sit clearly above the measured floor. */
export function samplePlaybackMeter(meter: PlaybackMeter, rms: number): boolean {
  if (rms > playbackGate(meter.floor)) {
    meter.hot += 1
    meter.calm = 0
    return meter.hot >= VAD_HOT_FRAMES
  }
  meter.calm += 1
  if (meter.calm > 3) meter.hot = 0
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
  if (novel.some((word) => word.length >= 4)) return false
  if (novel.length >= 2) return false
  return true
}

/** Real speech interrupts. Echo of the reply and empty recognition do not. */
export function shouldStopForSpeech(heard: string, spoken: string): boolean {
  if (!isClearSpeech(heard)) return false
  return !isSpokenEcho(heard, spoken)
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

export function transcriptOf(results: ArrayLike<SpeechResultRow>): string {
  let text = ''
  for (let i = 0; i < results.length; i++) {
    text += `${results[i]?.[0]?.transcript ?? ''} `
  }
  return text.replace(/\s+/g, ' ').trim()
}

export function pickEnglishVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? []
  return (
    voices.find((voice) => voice.lang.toLowerCase() === 'en-in') ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith('en')) ??
    null
  )
}
