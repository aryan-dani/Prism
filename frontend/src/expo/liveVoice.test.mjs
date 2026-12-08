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
