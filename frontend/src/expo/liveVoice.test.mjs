import test from 'node:test'
import assert from 'node:assert/strict'

const voice = await import('./liveVoice.ts')

test('empty recognition does not stop playback', () => {
  assert.equal(voice.shouldStopForSpeech('', 'Clean the spray wand with hot water.'), false)
  assert.equal(voice.shouldStopForSpeech('   ', 'Clean the spray wand with hot water.'), false)
})

test('an echo of the reply does not stop playback', () => {
  assert.equal(
    voice.shouldStopForSpeech(
      'press and hold the position icon to clean the spray wand',
      'Press and hold the Position icon to clean the spray wand with hot water.',
    ),
    false,
  )
})

test('a real different transcript stops playback', () => {
  assert.equal(
    voice.shouldStopForSpeech('please stop talking now', 'Clean the spray wand with hot water.'),
    true,
  )
})

test('the playback gate stays above the measured floor', () => {
  const floor = 0.02
  const gate = voice.playbackGate(floor)
  assert.ok(gate > floor)
  assert.ok(gate >= 0.055)
  assert.ok(0.4 > gate)
})

test('sustained input above the playback floor stops playback', () => {
  const meter = voice.freshPlaybackMeter()
  voice.armPlaybackMeter(meter, 0.2)
  for (let i = 0; i < voice.VAD_HOT_FRAMES + 4; i++) {
    assert.equal(voice.samplePlaybackMeter(meter, meter.floor), false)
  }
  const loud = voice.playbackGate(meter.floor) + 0.05
  let stopped = false
  for (let i = 0; i < voice.VAD_HOT_FRAMES - 1; i++) {
    stopped = voice.samplePlaybackMeter(meter, loud)
  }
  assert.equal(stopped, false)
  assert.equal(voice.samplePlaybackMeter(meter, loud), true)
})

const reply = 'Clean the spray wand with hot water.'

test('a misheard echo does not stop playback', () => {
  assert.equal(
    voice.shouldStopForSpeech(
      'press and hold the position icon to clean the spray one',
      'Press and hold the Position icon to clean the spray wand with hot water.',
    ),
    false,
  )
})

test('brief noise does not stop playback or end the utterance', () => {
  for (const noise of ['uh', 'hmm', 'ah', 'ah the']) {
    assert.equal(voice.shouldStopForSpeech(noise, reply), false)
    assert.equal(voice.shouldEndUtterance(noise, reply), false)
  }
})

test('empty audio and echo do not end his utterance', () => {
  const spoken = 'Press and hold the Position icon to clean the spray wand with hot water.'
  assert.equal(voice.shouldEndUtterance('', spoken), false)
  assert.equal(voice.shouldEndUtterance('   ', spoken), false)
  assert.equal(
    voice.shouldEndUtterance('press and hold the position icon to clean the spray wand', spoken),
    false,
  )
})

test('a recognizer restart does not end his utterance early', () => {
  const heard = 'please stop talking now'
  assert.equal(
    voice.endpointDecision({ heard, spoken: reply, recognitionEnded: true, silenceMs: 0 }),
    'wait',
  )
  assert.equal(
    voice.endpointDecision({
      heard,
      spoken: reply,
      recognitionEnded: true,
      silenceMs: voice.ENDPOINT_MS - 1,
    }),
    'wait',
  )
  assert.equal(
    voice.endpointDecision({ heard: '', spoken: reply, recognitionEnded: true, silenceMs: 5_000 }),
    'wait',
  )
  assert.equal(
    voice.endpointDecision({ heard: 'uh', spoken: reply, recognitionEnded: false, silenceMs: 5_000 }),
    'wait',
  )
})

test('a real sentence commits only after the silence window', () => {
  const heard = 'please stop talking now'
  assert.equal(
    voice.endpointDecision({
      heard,
      spoken: reply,
      recognitionEnded: false,
      silenceMs: voice.ENDPOINT_MS - 1,
    }),
    'wait',
  )
  assert.equal(
    voice.endpointDecision({ heard, spoken: reply, recognitionEnded: false, silenceMs: voice.ENDPOINT_MS }),
    'commit',
  )
})

test('the playback gate stays well above the measured floor', () => {
  assert.equal(voice.VAD_GATE_MIN, 0.055)
  assert.equal(voice.VAD_GATE_MARGIN, 0.035)
  assert.equal(voice.VAD_GATE_RATIO, 1.45)
  assert.equal(voice.VAD_HOT_FRAMES, 16)
  assert.equal(voice.VAD_CALM_RESET, 8)
  assert.equal(voice.PLAYBACK_HEARD_RMS, 0.02)
  assert.equal(voice.playbackGate(0), voice.VAD_GATE_MIN)
  assert.equal(voice.playbackGate(0.2), 0.29)
  assert.ok(voice.playbackGate(0.2) >= 0.2 * voice.VAD_GATE_RATIO)
  assert.equal(voice.playbackIsAudible(0.01), false)
  assert.equal(voice.playbackIsAudible(0.03), true)
})

test('room noise and a brief burst do not stop playback', () => {
  const meter = voice.freshPlaybackMeter()
  voice.armPlaybackMeter(meter, 0.03)
  const gate = voice.playbackGate(meter.floor)
  const room = meter.floor + 0.02
  assert.ok(room < gate)
  for (let i = 0; i < voice.VAD_HOT_FRAMES + 8; i++) {
    assert.equal(voice.samplePlaybackMeter(meter, room), false)
  }
  const burst = gate + 0.05
  for (let i = 0; i < Math.floor(voice.VAD_HOT_FRAMES / 2); i++) {
    assert.equal(voice.samplePlaybackMeter(meter, burst), false)
  }
  for (let i = 0; i < voice.VAD_CALM_RESET; i++) {
    assert.equal(voice.samplePlaybackMeter(meter, room), false)
  }
  for (let i = 0; i < Math.floor(voice.VAD_HOT_FRAMES / 2); i++) {
    assert.equal(voice.samplePlaybackMeter(meter, burst), false)
  }
})

test('a syllable gap still lets sustained speech stop playback', () => {
  const meter = voice.freshPlaybackMeter()
  voice.armPlaybackMeter(meter, 0.04)
  const loud = voice.playbackGate(meter.floor) + 0.05
  for (let i = 0; i < 10; i++) assert.equal(voice.samplePlaybackMeter(meter, loud), false)
  for (let i = 0; i < 4; i++) assert.equal(voice.samplePlaybackMeter(meter, meter.floor), false)
  let stopped = false
  for (let i = 0; i < 6; i++) stopped = voice.samplePlaybackMeter(meter, loud)
  assert.equal(stopped, true)
})

test('speech rate and pitch stay conversational and playback does not lead in', () => {
  assert.equal(voice.SPEECH_RATE, 0.94)
  assert.equal(voice.SPEECH_PITCH, 0.98)
  assert.equal(voice.SPEECH_VOLUME, 1)
  assert.equal(voice.SPEAK_START_MS, 40)
  assert.equal(voice.speakDelayMs(false), 0)
  assert.equal(voice.speakDelayMs(true), 40)
  assert.ok(voice.SPEAK_START_MS < voice.FIRST_WORD_MARK_MS)
  assert.deepEqual(voice.speakingProsody(), { rate: 0.94, pitch: 0.98, volume: 1 })
  assert.equal(voice.ENDPOINT_MS, 450)
})

test('a natural English voice beats a flat local desktop robot', () => {
  const remote = voice.chooseEnglishVoice([
    { lang: 'en-IN', localService: false, name: 'Google en-IN' },
    { lang: 'en-US', localService: true, name: 'Microsoft Aria' },
    { lang: 'hi-IN', localService: true, name: 'Microsoft Swara' },
  ])
  assert.equal(remote?.name, 'Microsoft Aria')
  const localIndia = voice.chooseEnglishVoice([
    { lang: 'en-US', localService: true, name: 'Microsoft Aria' },
    { lang: 'en-IN', localService: true, name: 'Microsoft Neerja' },
  ])
  assert.equal(localIndia?.name, 'Microsoft Neerja')
  const natural = voice.chooseEnglishVoice([
    { lang: 'en-IN', localService: true, name: 'Microsoft Heera' },
    { lang: 'en-US', localService: false, name: 'Microsoft Aria Online (Natural)' },
  ])
  assert.equal(natural?.name, 'Microsoft Aria Online (Natural)')
})

test('a misheard spray wound is stored as the wand', () => {
  assert.equal(
    voice.hearFixtureWords('How do I clean the blade spray wound?'),
    'How do I clean the blade spray wand?',
  )
  assert.equal(voice.hearFixtureWords('Wounds on the seat'), 'wands on the seat')
  assert.equal(
    voice.hearFixtureWords('its the noomi toilet the seat is not heating'),
    'its the Numi toilet the seat is not heating',
  )
  assert.equal(voice.hearFixtureWords('the blaid spray wand'), 'the Blade spray wand')
})

test('kokoro speech splits a slurred can open a', () => {
  assert.equal(voice.kokoroSpeech('Yes you can open a ticket.'), 'Yes you can, open, a ticket.')
})

test('spoken reply skips the repeated step list', () => {
  const heard = voice.spokenLead(
    'Install a CR2032 battery.\n\nRemove the cover.\nInstall the battery.',
  )
  assert.equal(heard, 'Install a CR2032 battery.')
})

test('sentence 0 is speakable before the rest of the reply arrives', () => {
  assert.deepEqual(voice.completeSentences('Clean the wand. The seal is', false), ['Clean the wand.'])
  assert.deepEqual(voice.unsentSentences('', 'Clean the wand. The seal is', false), ['Clean the wand.'])
  assert.deepEqual(voice.unsentSentences('Clean the wand.', 'Clean the wand. The seal is bad.', true), [
    'The seal is bad.',
  ])
  assert.deepEqual(voice.unsentSentences('Clean the wand. The seal is bad.', 'Clean the wand.', true), [])
})
