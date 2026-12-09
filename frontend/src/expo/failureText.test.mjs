import test from 'node:test'
import assert from 'node:assert/strict'

const { readableFailure } = await import('./failureText.ts')

const sentence = 'Ollama at http://100.111.110.89:11434 did not answer: timed out'

test('a broken detail wrapper becomes the sentence', () => {
  const raw = `["detail":"${sentence}"]`
  assert.equal(readableFailure(raw, 'fallback'), sentence)
  assert.equal(raw.includes('['), true)
  assert.equal(readableFailure(raw, 'fallback').includes('['), false)
})

test('a JSON detail body becomes the sentence', () => {
  assert.equal(readableFailure(`{"detail":"${sentence}"}`, 'fallback'), sentence)
})

test('plain text stays plain', () => {
  assert.equal(readableFailure('The desk could not finish', 'fallback'), 'The desk could not finish')
})

test('an empty body uses the fallback', () => {
  assert.equal(readableFailure('  ', 'The desk could not finish'), 'The desk could not finish')
})
