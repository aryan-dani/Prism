/**
 * Live speech for the Expo desk. The browser listens, speaks, and barges in.
 * Nothing here calls a model or the showfloor GPU.
 *
 * Listen until a pause, let the desk show thinking, then speak from the first
 * sentence. The caller can interrupt.
 *
 * The desk speaks the final lead once (Support waits for finished). Streaming
 * drafts are not spoken, so a corrected first sentence does not restart.
 * FIRST_WORD_MARK_MS only reports onstart. Soft prosody keeps neural voices
 * from sounding clipped.
 */

import { speakExpoLead } from '../api'
import {
  ENDPOINT_MS,
  FIRST_WORD_MARK_MS,
  LISTEN_RESTART_MS,
  VAD_ARM_MS,
  armPlaybackMeter,
  endpointDecision,
  freshPlaybackMeter,
  pickEnglishVoice,
  playbackIsAudible,
  kokoroSpeech,
  samplePlaybackMeter,
  shouldEndUtterance,
  shouldStopForSpeech,
  speakDelayMs,
  speakingProsody,
  speechRecognitionCtor,
  transcriptOf,
  unsentSentences,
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
  speak: (text: string, startedAt: number, armed: number, finished?: boolean, onAudible?: () => void) => void
  hold: () => void
  release: () => void
  isArmed: (armed: number) => boolean
  isLive: () => boolean
  isSpeaking: () => boolean
  listen: () => void
  dispose: () => void
}

export function createLiveSpeech(handlers: LiveSpeechHandlers): LiveSpeech {
  let recognition: SpeechRecognitionLike | null = null
  let epoch = 0
  let listenGen = 0
  let token = 0
  let live = false
  let speaking = false
  let transcript = ''
  let endpointTimer: number | null = null
  let voicedAt = 0
  let stopVad: (() => void) | null = null
  let stopBarge: (() => void) | null = null
  let bargeArmed = 0
  let spokenNow = ''
  let queuedText = ''
  let finishHook: SpeechSynthesisUtterance | null = null
  let marked = false
  let holding = false
  let flushing = false
  let flushTimer: number | null = null
  let flushStamp = 0
  let holdMic: MediaStream | null = null
  let localAudio: HTMLAudioElement | null = null
  let localObjectUrl: string | null = null
  let localAbort: AbortController | null = null

  function openHoldMic() {
    if (!navigator.mediaDevices?.getUserMedia || holdMic) return
    void navigator.mediaDevices
      .getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
          channelCount: 1,
        },
      })
      .then((stream) => {
        if (!holding) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        holdMic = stream
      })
      .catch(() => {
        /* Recognition still runs if the boost stream is declined. */
      })
  }

  function closeHoldMic() {
    holdMic?.getTracks().forEach((track) => track.stop())
    holdMic = null
  }

  function clearEndpoint() {
    if (endpointTimer !== null) {
      window.clearTimeout(endpointTimer)
      endpointTimer = null
    }
  }

  function haltLocalAudio() {
    localAbort?.abort()
    localAbort = null
    if (localAudio) {
      localAudio.onended = null
      localAudio.onerror = null
      localAudio.pause()
      localAudio.src = ''
      localAudio = null
    }
    if (localObjectUrl) {
      URL.revokeObjectURL(localObjectUrl)
      localObjectUrl = null
    }
  }

  function haltMeter() {
    stopVad?.()
    stopVad = null
  }

  function haltBarge() {
    stopBarge?.()
    stopBarge = null
    bargeArmed = 0
  }

  function haltVad() {
    haltMeter()
    haltBarge()
  }

  function bump(): number {
    token += 1
    queuedText = ''
    finishHook = null
    marked = false
    haltLocalAudio()
    window.speechSynthesis?.cancel()
    speaking = false
    handlers.onSpeaking(false)
    haltVad()
    return token
  }

  function pauseListen(keepTimer = false) {
    epoch += 1
    if (!keepTimer) clearEndpoint()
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
    finishHook = null
    handlers.onSpeaking(false)
    haltVad()
    if (live) listen()
  }

  function applyProsody(utter: SpeechSynthesisUtterance) {
    const prosody = speakingProsody()
    const voice = pickEnglishVoice()
    utter.lang = voice?.lang || 'en-IN'
    if (voice) utter.voice = voice
    utter.rate = prosody.rate
    utter.pitch = prosody.pitch
    utter.volume = prosody.volume
  }

  async function startVad(armed: number) {
    haltMeter()
    if (!navigator.mediaDevices?.getUserMedia) return
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true },
          autoGainControl: { ideal: false },
        },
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
    const meter = freshPlaybackMeter()
    let armAt = 0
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
      if (armAt === 0) {
        if (!playbackIsAudible(rms)) {
          raf = window.requestAnimationFrame(tick)
          return
        }
        armAt = performance.now()
      }
      if (performance.now() - armAt < VAD_ARM_MS) {
        armPlaybackMeter(meter, rms)
        raf = window.requestAnimationFrame(tick)
        return
      }
      if (samplePlaybackMeter(meter, rms)) {
        shutdown()
        if (token === armed) interrupt()
        return
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
  }

  function hookFinish(utter: SpeechSynthesisUtterance, armed: number) {
    if (finishHook && finishHook !== utter) {
      finishHook.onend = null
      finishHook.onerror = null
    }
    finishHook = utter
    utter.onend = () => finishSpeaking(armed)
    utter.onerror = () => finishSpeaking(armed)
  }

  function buildUtters(parts: string[], startedAt: number, armed: number, lead: boolean, onAudible?: () => void) {
    return parts.map((sentence, index) => {
      const utter = new SpeechSynthesisUtterance(sentence)
      applyProsody(utter)
      if (lead && index === 0) {
        utter.onstart = () => {
          onAudible?.()
          const at = performance.now()
          window.setTimeout(() => {
            if (!marked && token === armed) {
              marked = true
              const ms = Math.max(0, Math.round(at - startedAt))
              handlers.onFirstWord(ms)
              handlers.onStatus(`First spoken word in ${ms} ms`)
            }
          }, FIRST_WORD_MARK_MS)
        }
        utter.onboundary = (event) => {
          if (event.name !== 'word' || marked || token !== armed) return
          marked = true
          const ms = Math.max(0, Math.round(performance.now() - startedAt))
          handlers.onFirstWord(ms)
          handlers.onStatus(`First spoken word in ${ms} ms`)
        }
      }
      return utter
    })
  }

  function enqueue(utters: SpeechSynthesisUtterance[], armed: number, restart: boolean, onAudible?: () => void) {
    const synth = window.speechSynthesis
    if (!synth || utters.length === 0) {
      onAudible?.()
      return
    }
    hookFinish(utters[utters.length - 1], armed)
    if (!restart) {
      if (token !== armed) {
        onAudible?.()
        return
      }
      if (synth.paused) synth.resume()
      for (const utter of utters) synth.speak(utter)
      return
    }
    const queueBusy = synth.speaking || synth.pending
    if (queueBusy) synth.cancel()
    const delay = speakDelayMs(queueBusy)
    const run = () => {
      if (token !== armed) {
        onAudible?.()
        return
      }
      if (synth.paused) synth.resume()
      for (const utter of utters) synth.speak(utter)
    }
    if (delay > 0) window.setTimeout(run, delay)
    else run()
  }

  function speakBrowser(parts: string[], startedAt: number, armed: number, lead: boolean, restart: boolean, onAudible?: () => void) {
    const utters = buildUtters(parts, startedAt, armed, lead, onAudible)
    if (!window.speechSynthesis || utters.length === 0) {
      onAudible?.()
      return
    }
    enqueue(utters, armed, restart, onAudible)
    ensureBarge(armed)
  }

  function speakLocalLead(clean: string, startedAt: number, armed: number, onAudible?: () => void) {
    const abort = new AbortController()
    localAbort = abort
    const playback = speakExpoLead(kokoroSpeech(clean), abort.signal)
    pauseListen()
    speaking = true
    marked = false
    queuedText = clean
    spokenNow = clean
    handlers.onSpeaking(true)
    handlers.onStatus('Speaking with Kokoro…')
    void playback
      .then(async (blob) => {
        if (token !== armed || abort.signal.aborted) return
        const url = URL.createObjectURL(blob)
        localObjectUrl = url
        const audio = new Audio(url)
        audio.playbackRate = 1.12
        audio.preload = 'auto'
        localAudio = audio
        audio.onended = () => {
          if (localObjectUrl === url) {
            URL.revokeObjectURL(url)
            localObjectUrl = null
          }
          localAudio = null
          finishSpeaking(armed)
        }
        audio.onerror = () => {
          haltLocalAudio()
          speakBrowser([clean], startedAt, armed, true, true, onAudible)
        }
        const at = performance.now()
        audio.onplay = () => {
          onAudible?.()
          window.setTimeout(() => {
            if (!marked && token === armed) {
              marked = true
              const ms = Math.max(0, Math.round(at - startedAt))
              handlers.onFirstWord(ms)
              handlers.onStatus(`First spoken word in ${ms} ms · Kokoro`)
            }
          }, FIRST_WORD_MARK_MS)
        }
        try {
          await audio.play()
          // onplay is the normal gate. Resolving play() covers a browser
          // that starts audio without that event.
          onAudible?.()
        } catch {
          haltLocalAudio()
          speakBrowser([clean], startedAt, armed, true, true, onAudible)
        }
      })
      .catch(() => {
        if (token !== armed || abort.signal.aborted) return
        localAbort = null
        speakBrowser([clean], startedAt, armed, true, true, onAudible)
      })
  }

  function speak(text: string, startedAt: number, armed: number, finished = false, onAudible?: () => void) {
    if (armed !== token) {
      onAudible?.()
      return
    }
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean) {
      onAudible?.()
      return
    }
    // Final lead: prefer local Kokoro (CPU) once. Streaming drafts stay silent.
    if (finished && !queuedText && !speaking) {
      speakLocalLead(clean, startedAt, armed, onAudible)
      return
    }
    const synth = window.speechSynthesis
    if (!synth) {
      onAudible?.()
      return
    }
    const rewrite = Boolean(queuedText) && !clean.startsWith(queuedText) && !queuedText.startsWith(clean)
    if (rewrite && finishHook) {
      finishHook.onend = null
      finishHook.onerror = null
      finishHook = null
      haltMeter()
    }
    const base = rewrite ? '' : queuedText
    const parts = unsentSentences(base, clean, rewrite ? true : finished)
    spokenNow = clean
    if (parts.length === 0) return
    const starting = !speaking || rewrite
    queuedText = `${base} ${parts.join(' ')}`.replace(/\s+/g, ' ').trim()
    if (starting) {
      pauseListen()
      speaking = true
      if (rewrite) marked = false
      handlers.onSpeaking(true)
      speakBrowser(parts, startedAt, armed, true, true)
      return
    }
    speakBrowser(parts, startedAt, armed, false, false)
  }

  /** Hold-to-talk. Automatic barge-in is off so playback does not stop on room noise. */
  function ensureBarge(_armed: number) {
    return
  }

  function hold() {
    holding = true
    flushing = false
    live = true
    if (speaking) bump()
    listen({ quiet: true })
    handlers.onLive(true)
    handlers.onStatus('Listening… release to send')
    openHoldMic()
  }

  function commitFlush() {
    if (!flushing) return
    flushing = false
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer)
      flushTimer = null
    }
    const text = transcript.trim()
    const started = flushStamp
    closeHoldMic()
    live = false
    handlers.onLive(false)
    epoch += 1
    listenGen += 1
    clearEndpoint()
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    recognition = null
    transcript = ''
    handlers.onListening(false)
    handlers.onHeard('')
    if (text) handlers.onEndpoint(text, started)
    else handlers.onStatus('Hold to talk')
  }

  function release() {
    if (!holding) return
    holding = false
    const rec = recognition
    flushStamp = voicedAt || performance.now()
    flushing = true
    if (!rec) {
      commitFlush()
      return
    }
    flushTimer = window.setTimeout(() => commitFlush(), 800)
    try {
      rec.stop()
    } catch {
      commitFlush()
    }
  }

  function biasFixtureWords(rec: SpeechRecognitionLike) {
  const host = window as unknown as {
    webkitSpeechGrammarList?: new () => { addFromString: (src: string, weight: number) => void }
    SpeechGrammarList?: new () => { addFromString: (src: string, weight: number) => void }
  }
  const Ctor = host.webkitSpeechGrammarList ?? host.SpeechGrammarList
  if (!Ctor) return
  try {
    const grammars = new Ctor()
    grammars.addFromString(
      '#JSGF V1.0; grammar fixture; public <word> = wand | spray wand | Numi | noomi | Blade | Sensate;',
      1,
    )
    rec.grammars = grammars
  } catch {
    /* The transcript correction still runs if the browser ignores grammars. */
  }
}

function watchBarge(spokenArmed: number) {
    stopBarge?.()
    stopBarge = null
    bargeArmed = 0
    const Ctor = speechRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-IN'
    rec.onresult = (event) => {
      if (token !== spokenArmed || !speaking) return
      const heard = transcriptOf(event.results)
      if (!shouldStopForSpeech(heard, spokenNow)) return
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
      if (token !== spokenArmed || !speaking || !live) return
      window.setTimeout(() => {
        if (token === spokenArmed && speaking) watchBarge(spokenArmed)
      }, LISTEN_RESTART_MS)
    }
    try {
      rec.start()
      bargeArmed = spokenArmed
      stopBarge = () => {
        try {
          rec.abort()
        } catch {
          /* ignore */
        }
      }
    } catch {
      stopBarge = null
      bargeArmed = 0
    }
  }

  function listen(options?: { quiet?: boolean; keep?: boolean }) {
    if (!live || speaking) return
    const keep = Boolean(options?.keep)
    const kept = keep ? transcript : ''
    const keptVoicedAt = voicedAt
    if (!keep) listenGen += 1
    const gen = listenGen
    pauseListen(keep)
    const turn = epoch
    transcript = kept
    voicedAt = keep ? keptVoicedAt : performance.now()
    const Ctor = speechRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    recognition = rec
    rec.continuous = true
    rec.interimResults = true
    rec.lang = 'en-IN'
    biasFixtureWords(rec)
    const schedule = () => {
      clearEndpoint()
      const scheduledGen = gen
      endpointTimer = window.setTimeout(() => {
        if (listenGen !== scheduledGen || !live || speaking) return
        const text = transcript.trim()
        const decision = endpointDecision({
          heard: text,
          spoken: spokenNow,
          recognitionEnded: false,
          silenceMs: ENDPOINT_MS,
        })
        if (decision !== 'commit') return
        epoch += 1
        listenGen += 1
        transcript = ''
        try {
          recognition?.abort()
        } catch {
          /* ignore */
        }
        recognition = null
        handlers.onListening(false)
        handlers.onHeard('')
        handlers.onEndpoint(text, voicedAt)
      }, ENDPOINT_MS)
    }
    rec.onresult = (event) => {
      if (epoch !== turn) return
      const session = transcriptOf(event.results)
      if (!session) return
      const text = [kept, session].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
      transcript = text
      handlers.onHeard(text)
      if (flushing) {
        const last = event.results[event.results.length - 1]
        if (last?.isFinal) commitFlush()
        return
      }
      if (holding) {
        voicedAt = performance.now()
        return
      }
      if (!shouldEndUtterance(text, spokenNow)) return
      voicedAt = performance.now()
      schedule()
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
      if (flushing) {
        commitFlush()
        return
      }
      handlers.onListening(false)
      if (holding && !speaking) {
        window.setTimeout(() => {
          if (holding && !speaking) listen({ quiet: true, keep: true })
        }, LISTEN_RESTART_MS)
        return
      }
      if (!live || speaking) return
      if (!shouldEndUtterance(transcript.trim(), spokenNow)) {
        transcript = ''
        clearEndpoint()
      }
      window.setTimeout(() => {
        if (epoch !== turn) return
        if (live && !speaking && !holding) listen({ quiet: true, keep: true })
      }, LISTEN_RESTART_MS)
    }
    try {
      rec.start()
      handlers.onListening(true)
      if (!options?.quiet) handlers.onStatus('Listening… pause to send')
    } catch {
      window.setTimeout(() => {
        if (!holding || recognition !== rec) {
          handlers.onListening(false)
          handlers.onStatus('Could not start the microphone')
          return
        }
        try {
          rec.start()
          handlers.onListening(true)
        } catch {
          handlers.onListening(false)
          handlers.onStatus('Could not start the microphone')
        }
      }, 0)
    }
  }

  function interrupt() {
    bump()
    handlers.onStatus('Interrupted. Listening…')
    if (live) listen({ quiet: true })
  }

  function dispose() {
    holding = false
    closeHoldMic()
    live = false
    epoch += 1
    listenGen += 1
    clearEndpoint()
    try {
      recognition?.abort()
    } catch {
      /* ignore */
    }
    recognition = null
    haltVad()
    haltLocalAudio()
    token += 1
    queuedText = ''
    spokenNow = ''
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
      applyProsody(unlock)
      unlock.volume = 0
      if (window.speechSynthesis?.paused) window.speechSynthesis.resume()
      window.speechSynthesis?.speak(unlock)
      window.speechSynthesis?.getVoices()
      live = true
      handlers.onLive(true)
      listen()
    },
    stop() {
      holding = false
      closeHoldMic()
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
    hold,
    release,
    isArmed: (armed: number) => token === armed,
    isLive: () => live,
    isSpeaking: () => speaking,
    listen,
    dispose,
  }
}
