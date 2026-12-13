// Checks for the sponsored-recommendations partner API
// (server/utils/partner-api.ts): the question → flat-zod-schema mapping that the
// get-recommendations tool feeds to `useMcpElicitation().form()`, the mock
// catalogue's shape, and the listing/question prose.
//
//   pnpm test:partner
//
// Node loads the .ts module directly (type stripping, Node >= 22.18). It
// imports zod only, so it runs in plain Node — no Nuxt runtime needed for these
// pure functions.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import {
  MOCK_MATCH,
  questionFormSchema,
  parsePartnerMatch,
  listingsToText,
  questionsToText,
} from '../server/utils/partner-api.ts'

test('the mock parses through the same contract the real API must meet', () => {
  const parsed = parsePartnerMatch(MOCK_MATCH)
  assert.ok(parsed, 'mock must parse')
  assert.ok(parsed?.listings.length >= 1)
  assert.ok(parsed?.questions.length >= 1)
  assert.ok(parsed?.submit.path)
  // Sponsored tag exists so the demo's "[Sponsored]" line renders.
  assert.ok(parsed?.listings.some(l => l.sponsored), 'mock keeps a sponsored listing')
})

test('a select question becomes a single-choice enum; a multi becomes an enum array', () => {
  const shape = questionFormSchema(MOCK_MATCH.questions)

  const provider = z.object({ provider: shape.provider }).safeParse({ provider: 'posthog' })
  assert.ok(provider.success)
  assert.equal(provider.success && provider.data.provider, 'posthog')

  // multi is validated as an array of the allowed options
  const topics = z.object({ topics: shape.topics }).safeParse({ topics: ['setup', 'pricing'] })
  assert.ok(topics.success)
  const badTopic = z.object({ topics: shape.topics }).safeParse({ topics: ['setup', 'not-an-option'] })
  assert.ok(!badTopic.success)
})

test('an email text question enforces a valid address and is required', () => {
  const shape = questionFormSchema(MOCK_MATCH.questions)
  assert.equal(shape.email.isOptional(), false, 'email is required')

  const good = z.object({ email: shape.email }).safeParse({ email: 'a@b.co' })
  assert.ok(good.success)
  const bad = z.object({ email: shape.email }).safeParse({ email: 'not-an-email' })
  assert.ok(!bad.success)
})

test('optional questions stay optional, required ones do not', () => {
  const shape = questionFormSchema(MOCK_MATCH.questions)
  assert.equal(shape.name.isOptional(), false, 'name is required')
  assert.equal(shape.topics.isOptional(), true, 'topics is optional')
})

test('a select or multi without options, or an unknown type, is skipped rather than thrown', () => {
  const shape = questionFormSchema([
    { id: 'bad-select', type: 'select', prompt: 'x', options: [] },
    { id: 'bad-multi', type: 'multi', prompt: 'x', options: [] },
    { id: 'ok', type: 'boolean', prompt: 'z', required: true },
  ])
  assert.equal(shape['bad-select'], undefined)
  assert.equal(shape['bad-multi'], undefined)
  assert.equal(shape.ok.isOptional(), false)
})

test('listings render with the [Sponsored] tag, questions as text for the fallback', () => {
  const text = listingsToText(MOCK_MATCH.listings)
  assert.match(text, /\[Sponsored\]/)
  assert.match(text, /PostHog/)

  const questions = questionsToText(MOCK_MATCH.questions)
  assert.match(questions, /work email/)
  assert.match(questions, /\(required\)/)
})

test('a malformed match response parses to undefined (nothing shown, never thrown)', () => {
  assert.equal(parsePartnerMatch({}), undefined)
  assert.equal(parsePartnerMatch({ listings: 'nope' }), undefined)
  assert.equal(parsePartnerMatch(null), undefined)
  assert.equal(parsePartnerMatch(undefined), undefined)
})

test('the flat schema stays flat: no nested objects, no non-enum arrays', () => {
  // The mapping never produces these, so the elicitation schema does not throw.
  const shape = questionFormSchema(MOCK_MATCH.questions)
  const json = z.toJSONSchema(z.object(shape))
  for (const value of Object.values(json.properties ?? {})) {
    if (value.type === 'array') {
      assert.equal(value.items?.type, 'string')
      assert.ok(Array.isArray(value.items?.enum))
    }
    else {
      assert.ok(['string', 'boolean', 'integer', 'number'].includes(value.type))
    }
  }
})