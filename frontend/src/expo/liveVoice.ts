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
export const VAD_ARM_MS = 220
export const VAD_HOT_FRAMES = 6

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
