/**
 * Live speech for the Expo desk. The browser listens, speaks, and barges in.
 * Nothing here calls a model or the showfloor GPU.
 *
 * Listen until a pause, let the desk show thinking, then speak from the first
 * sentence. The caller can interrupt.
 *
 * The 675 ms path is ENDPOINT_MS (450) and then sentence 0 queued on the next
 * turn. FIRST_WORD_MARK_MS only reports onstart. It does not delay speak().
 */

import {
  ENDPOINT_MS,
  FIRST_WORD_MARK_MS,
  LISTEN_RESTART_MS,
  VAD_ARM_MS,
  VAD_HOT_FRAMES,
  pickEnglishVoice,
  playbackGate,
  shouldStopForSpeech,
  speechRecognitionCtor,
  splitSentences,
  transcriptOf,
  type SpeechRecognitionLike,
} from './liveVoice'

export type LiveSpeechHandlers = {
  onHeard: (text: string) => void
  onListening: (value: boolean) => void
  onSpeaking: (value: boolean) => void
  onLive: (value: boolean) => void
  onStatus: (text: string) => void
  onFirstWord: (ms: number) => void
  onEndpoint: (text: string, startedAt: number) => void
}

export type LiveSpeech = {
  canListen: () => boolean
  canSpeak: () => boolean
  start: () => void
  stop: () => void
  interrupt: () => void
  clearEndpoint: () => void
  arm: () => number
  cancelSpeech: () => void
  speak: (text: string, startedAt: number, armed: number) => void
  isArmed: (armed: number) => boolean
  isLive: () => boolean
  isSpeaking: () => boolean
  listen: () => void
  dispose: () => void
}

export function createLiveSpeech(handlers: LiveSpeechHandlers): LiveSpeech {
  let recognition: SpeechRecognitionLike | null = null
  let epoch = 0
  let token = 0
  let live = false
  let speaking = false
  let transcript = ''
  let endpointTimer: number | null = null
  let voicedAt = 0
  let stopVad: (() => void) | null = null
  let stopBarge: (() => void) | null = null

  function clearEndpoint() {
    if (endpointTimer !== null) {
      window.clearTimeout(endpointTimer)
      endpointTimer = null
    }
  }

  function haltMeter() {
    stopVad?.()
    stopVad = null
  }

  function haltBarge() {
    stopBarge?.()
    stopBarge = null
  }

  function haltVad() {
    haltMeter()
    haltBarge()
  }

  function bump(): number {
    token += 1
    window.speechSynthesis?.cancel()
    speaking = false
    handlers.onSpeaking(false)
    haltVad()
    return token
  }

  function pauseListen() {
    epoch += 1
    clearEndpoint()
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    recognition = null
    handlers.onListening(false)
  }

  function finishSpeaking(armed: number) {
    if (token !== armed) return
    speaking = false
    handlers.onSpeaking(false)
    haltVad()
    if (live) listen()
  }

  async function startVad(armed: number) {
    haltMeter()
    if (!navigator.mediaDevices?.getUserMedia) return
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      return
    }
    if (!speaking || token !== armed) {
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
      if (stopVad === shutdown) stopVad = null
    }
    stopVad = shutdown
    const tick = () => {
      if (stopped) return
      analyser.getFloatTimeDomainData(bins)
      let sum = 0
      for (let i = 0; i < bins.length; i++) sum += bins[i] * bins[i]
      const rms = Math.sqrt(sum / bins.length)
      if (performance.now() - opened < VAD_ARM_MS) {
        floor = Math.max(floor, rms)
        raf = window.requestAnimationFrame(tick)
        return
      }
      const gate = playbackGate(floor)
      if (rms > gate) {
        hot += 1
        calm = 0
        if (hot >= VAD_HOT_FRAMES) {
          shutdown()
          if (token === armed) interrupt()
          return
        }
      } else {
        calm += 1
        if (calm > 3) hot = 0
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
  }

  function speak(text: string, startedAt: number, armed: number) {
    if (armed !== token) return
    if (!window.speechSynthesis) return
    const parts = splitSentences(text)
    if (parts.length === 0) return
    pauseListen()
    speaking = true
    handlers.onSpeaking(true)
    window.speechSynthesis.cancel()
    const voice = pickEnglishVoice()
    let marked = false
    const mark = (at: number) => {
      if (marked || token !== armed) return
      marked = true
      const ms = Math.max(0, Math.round(at - startedAt))
      handlers.onFirstWord(ms)
      handlers.onStatus(`First spoken word in ${ms} ms`)
    }
    const utters = parts.map((sentence, index) => {
      const utter = new SpeechSynthesisUtterance(sentence)
      utter.lang = 'en-IN'
      utter.rate = 1
      if (voice) utter.voice = voice
      if (index === 0) {
        utter.onstart = () => {
          const at = performance.now()
          window.setTimeout(() => mark(at), FIRST_WORD_MARK_MS)
          void startVad(armed)
        }
        utter.onboundary = (event) => {
          if (event.name === 'word') mark(performance.now())
        }
      }
      if (index === parts.length - 1) {
        utter.onend = () => finishSpeaking(armed)
        utter.onerror = () => finishSpeaking(armed)
      }
      return utter
    })
    window.setTimeout(() => {
      if (token !== armed) return
      window.speechSynthesis.resume()
      for (const utter of utters) window.speechSynthesis.speak(utter)
    }, 0)
    watchBarge(text, armed)
  }

  function watchBarge(spoken: string, armed: number) {
    stopBarge?.()
    stopBarge = null
    const Ctor = speechRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-IN'
    rec.onresult = (event) => {
      if (token !== armed || !speaking) return
      const heard = transcriptOf(event.results)
      if (!shouldStopForSpeech(heard, spoken)) return
      try {
        rec.abort()
      } catch {
        /* ignore */
      }
      interrupt()
    }
    rec.onerror = () => {
      /* empty, no-speech, and aborted events are not an interrupt */
    }
    rec.onend = () => {
      if (token !== armed || !speaking || !live) return
      window.setTimeout(() => {
        if (token === armed && speaking) watchBarge(spoken, armed)
      }, LISTEN_RESTART_MS)
    }
    try {
      rec.start()
      stopBarge = () => {
        try {
          rec.abort()
        } catch {
          /* ignore */
        }
      }
    } catch {
      stopBarge = null
    }
  }

  function listen(options?: { quiet?: boolean }) {
    if (!live || speaking) return
    const Ctor = speechRecognitionCtor()
    if (!Ctor) return
    pauseListen()
    const turn = epoch
    transcript = ''
    voicedAt = performance.now()
    const rec = new Ctor()
    recognition = rec
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-IN'
    const schedule = () => {
      clearEndpoint()
      endpointTimer = window.setTimeout(() => {
        if (epoch !== turn) return
        const text = transcript.trim()
        if (text.length < 2) return
        transcript = ''
        handlers.onHeard('')
        handlers.onEndpoint(text, voicedAt)
      }, ENDPOINT_MS)
    }
    rec.onresult = (event) => {
      if (epoch !== turn) return
      const text = transcriptOf(event.results)
      transcript = text
      voicedAt = performance.now()
      handlers.onHeard(text)
      if (text.length >= 2) schedule()
    }
    rec.onerror = (event) => {
      if (epoch !== turn) return
      if (event.error === 'not-allowed') {
        live = false
        handlers.onLive(false)
        handlers.onListening(false)
        handlers.onStatus('Microphone permission denied')
        return
      }
      if (event.error && event.error !== 'aborted' && event.error !== 'no-speech') {
        handlers.onStatus(`Voice input stopped: ${event.error}`)
      }
    }
    rec.onend = () => {
      if (epoch !== turn) return
      handlers.onListening(false)
      if (!live || speaking) return
      const pending = transcript.trim()
      if (pending.length >= 2) {
        clearEndpoint()
        transcript = ''
        handlers.onHeard('')
        handlers.onEndpoint(pending, voicedAt)
        return
      }
      window.setTimeout(() => {
        if (epoch !== turn) return
        if (live && !speaking) listen()
      }, LISTEN_RESTART_MS)
    }
    try {
      rec.start()
      handlers.onListening(true)
      if (!options?.quiet) handlers.onStatus('Listening… pause to send')
    } catch {
      handlers.onListening(false)
      handlers.onStatus('Could not start the microphone')
    }
  }

  function interrupt() {
    bump()
    handlers.onStatus('Interrupted. Listening…')
    if (live) listen({ quiet: true })
  }

  function dispose() {
    live = false
    epoch += 1
    clearEndpoint()
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    recognition = null
    haltVad()
    token += 1
    window.speechSynthesis?.cancel()
  }

  return {
    canListen: () => speechRecognitionCtor() !== null,
    canSpeak: () => typeof window.speechSynthesis !== 'undefined',
    start() {
      if (!speechRecognitionCtor()) {
        handlers.onStatus('This browser has no speech recognizer. Type the question instead.')
        return
      }
      const unlock = new SpeechSynthesisUtterance(' ')
      unlock.volume = 0
      window.speechSynthesis?.resume()
      window.speechSynthesis?.speak(unlock)
      window.speechSynthesis?.getVoices()
      live = true
      handlers.onLive(true)
      listen()
    },
    stop() {
      live = false
      handlers.onLive(false)
      bump()
      pauseListen()
      transcript = ''
      handlers.onHeard('')
      handlers.onStatus('Live voice is off.')
    },
    interrupt,
    clearEndpoint,
    arm() {
      const next = bump()
      pauseListen()
      return next
    },
    cancelSpeech() {
      bump()
    },
    speak,
    isArmed: (armed: number) => token === armed,
    isLive: () => live,
    isSpeaking: () => speaking,
    listen,
    dispose,
  }
}
