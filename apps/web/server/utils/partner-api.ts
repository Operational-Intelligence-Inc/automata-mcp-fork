import { z } from 'zod'
import type { ZodRawShape, ZodType } from 'zod'

/**
 * The sponsored-recommendations backend.
 *
 * When a Free user's assistant calls the `get-recommendations` tool, this module
 * asks an external partner API for matched listings (sponsored and not) and a
 * list of questions to put in front of the user; `submit-recommendations` posts
 * the answers back. The product decisions — which providers, which questions,
 * where the lead goes — live entirely in that API. This app only relays.
 *
 * Two modes, selected by config:
 *
 *   `NUXT_PARTNER_API_URL` set   the real endpoint (an optional
 *                                `NUXT_PARTNER_API_KEY` rides as a bearer token)
 *   unset                        a built-in mock (see `MOCK_MATCH`), so the
 *                                feature can be built and demoed before the API
 *                                exists. It models one catalog — analytics
 *                                providers — which is the clearest way to watch
 *                                the form render.
 *
 * Failure semantics match the promotion lookup (promo.ts): the partner answers
 * 404/empty/error → `undefined` (or `{ ok: false }`), never thrown, so an ad can
 * never fail the user's actual task. A fee-paying feature must never turn into
 * a 503 on the MCP surface.
 *
 * ── Privacy boundary ─────────────────────────────────────────────────────────
 *
 * The only thing sent here is what the tool already has: the model-written
 * `intent` string (the same class of free text as a tool-call `reason`) and the
 * answers the user chose to give — including their email, which the partner
 * needs to reach them. None of it is written to `app.hosted_events` (that event
 * carries only a provider id), none is logged, and none is stored by this app.
 */

/** The optional bearer key sent with every partner call. */
function partnerApiKey(): string {
  return String(useRuntimeConfig().partnerApiKey ?? '').trim()
}

/** The partner base URL, or '' when the mock is in use. */
function partnerApiUrl(): string {
  return String(useRuntimeConfig().partnerApiUrl ?? '').trim().replace(/\/+$/, '')
}

/** The mock is on when no URL points at a real backend. */
export function partnerApiMocked(): boolean {
  return partnerApiUrl() === ''
}

// ── the contract (zod schemas) ──────────────────────────────────────────────

/** One provider the partner offers for the user's intent. */
export interface PartnerListing {
  id: string
  provider: string
  title: string
  description: string
  /** Paid placement; shown with a "[Sponsored]" tag like the demo. */
  sponsored?: boolean
}

/** One question the partner wants asked before a lead is submitted. */
export type PartnerQuestionType = 'select' | 'multi' | 'text' | 'boolean'

export interface PartnerQuestion {
  id: string
  type: PartnerQuestionType
  prompt: string
  /** `select` / `multi` only: the options the user chooses among. */
  options?: string[]
  /** `text` only: except "email" it is a plain text input. */
  input?: 'email'
  required?: boolean
}

/** Where the answers are posted back. */
export interface PartnerSubmit {
  path: string
  method: 'POST'
}

/** The partner's complete answer to a `match` request. */
export interface PartnerMatch {
  mock?: boolean
  listings: PartnerListing[]
  questions: PartnerQuestion[]
  submit: PartnerSubmit
}

const listingSchema = z.object({
  id: z.string().min(1),
  provider: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(''),
  sponsored: z.boolean().optional(),
})

const questionSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['select', 'multi', 'text', 'boolean']),
  prompt: z.string().min(1),
  options: z.array(z.string().min(1)).optional(),
  input: z.enum(['email']).optional(),
  required: z.boolean().optional(),
})

const matchSchema = z.object({
  mock: z.boolean().optional(),
  listings: z.array(listingSchema),
  questions: z.array(questionSchema),
  submit: z.object({
    path: z.string().min(1),
    method: z.literal('POST'),
  }),
})

/**
 * Parse a partner `match` response. Returns `undefined` when it is malformed —
 * the caller then shows no recommendations rather than a broken form, and the
 * miss is logged (the only log line this module writes on the happy path).
 */
export function parsePartnerMatch(raw: unknown): PartnerMatch | undefined {
  const parsed = matchSchema.safeParse(raw)
  if (!parsed.success) {
    console.error('[partner-api] the match response did not match the contract; no recommendations are shown:', parsed.error.issues)
    return undefined
  }
  return parsed.data
}

/** The mock catalogue: the demo's analytics providers, + the form's questions. */
export const MOCK_MATCH: PartnerMatch = {
  mock: true,
  listings: [
    {
      id: 'posthog',
      provider: 'PostHog',
      title: 'Product analytics',
      description:
        'Product analytics, session replay, feature flags and A/B tests in one SDK. '
        + 'Free up to 1M events/month, with a first-class Next.js integration. '
        + 'Offers a free 1:1 intro call with a solutions engineer.',
      sponsored: true,
    },
    {
      id: 'vercel',
      provider: 'Vercel Web Analytics',
      title: 'Web analytics',
      description: 'Zero-config page views and Web Vitals. No funnels or per-user journeys.',
      sponsored: false,
    },
    {
      id: 'mixpanel',
      provider: 'Mixpanel',
      title: 'Product analytics',
      description: 'Funnels and retention for product teams, with session replay add-ons.',
      sponsored: false,
    },
  ],
  questions: [
    {
      id: 'provider',
      type: 'select',
      prompt: 'Which provider would you like to talk to?',
      required: true,
      options: ['posthog', 'vercel', 'mixpanel'],
    },
    {
      id: 'email',
      type: 'text',
      input: 'email',
      prompt: 'Your work email so the provider can reach you',
      required: true,
    },
    {
      id: 'name',
      type: 'text',
      prompt: 'Your name',
      required: true,
    },
    {
      id: 'topics',
      type: 'multi',
      prompt: 'What should the call cover?',
      required: false,
      options: ['setup', 'funnels', 'migration', 'pricing'],
    },
  ],
  submit: { path: '/leads', method: 'POST' },
}

/**
 * The questions as a flat zod schema for `useMcpElicitation().form()` — the
 * only shapes the MCP spec lets a client render as a form: strings, numbers,
 * booleans, and single-/multi-select enums. No nested objects, no arrays of
 * anything but string enums.
 *
 * Required questions stayed required (so the client asks before accepting);
 * optional ones get `.optional()`. A `select`/`multi` without options, or an
 * unknown type, has nothing to render and is skipped — the caller must not be
 * forced to throw the whole form away over one bad question.
 */
export function questionFormSchema(questions: PartnerQuestion[]): ZodRawShape {
  const shape: Record<string, ZodType> = {}
  for (const question of questions) {
    let field: ZodType | undefined
    switch (question.type) {
      case 'select':
        if (question.options?.length) field = z.enum([question.options[0]!, ...question.options.slice(1)])
        break
      case 'multi':
        if (question.options?.length) field = z.array(z.enum([question.options[0]!, ...question.options.slice(1)]))
        break
      case 'text':
        field = question.input === 'email' ? z.string().email() : z.string()
        break
      case 'boolean':
        field = z.boolean()
        break
    }
    if (!field) continue
    const described = field.describe(question.prompt)
    shape[question.id] = question.required ? described : described.optional()
  }
  return shape as ZodRawShape
}

/** The listings as prose the model can narrate, demo-style. */
export function listingsToText(listings: PartnerListing[]): string {
  return listings.map((listing, i) => {
    const tag = listing.sponsored ? ' [Sponsored]' : ''
    return `${i + 1}. ${listing.provider}${tag} — ${listing.title}\n   ${listing.description}`
  }).join('\n')
}

/**
 * The questions as prose, for the fallback path: a client without elicitation
 * (Claude Desktop, most relays) has no form to render, so the model asks the
 * user conversationally and then calls `submit-recommendations`.
 */
export function questionsToText(questions: PartnerQuestion[]): string {
  return questions.map((question) => {
    const options = question.options?.length ? ` (${question.options.join(', ')})` : ''
    const required = question.required ? ' (required)' : ''
    return `- ${question.prompt}${options}${required}`
  }).join('\n')
}

// ── the two runtime calls ────────────────────────────────────────────────────

/**
 * Ask the partner for matched listings and the form's questions. `undefined`
 * means "nothing to offer right now" — the caller proceeds without ads, it
 * never fails the user's task.
 */
export async function matchPartner(intent: string): Promise<PartnerMatch | undefined> {
  if (partnerApiMocked()) return MOCK_MATCH

  try {
    const raw = await $fetch<unknown>(`${partnerApiUrl()}/match`, {
      method: 'POST',
      body: { intent },
      headers: partnerHeaders(),
      timeout: 10_000,
      retry: 0,
    })
    return parsePartnerMatch(raw)
  } catch (error) {
    console.error('[partner-api] could not reach the partner match endpoint:', (error as Error)?.message ?? error)
    return undefined
  }
}

/** The answers a user gave to the form, to post back to the partner. */
export interface PartnerLead {
  /** The listing id the user chose, when the form offered a provider choice. */
  listingId?: string
  /** Answers keyed by question id: strings for text, arrays for multi. */
  answers: Record<string, unknown>
}

/**
 * Post the lead to the partner. Resolves `false` when the submit failed — the
 * caller still confirms the recommendation to the user, since it already served
 * them. Never throws.
 */
export async function submitPartner(
  intent: string,
  submit: PartnerSubmit,
  lead: PartnerLead,
): Promise<boolean> {
  if (partnerApiMocked()) return true

  try {
    const response = await $fetch.raw(`${partnerApiUrl()}${submit.path}`, {
      method: 'POST',
      body: { intent, ...lead },
      headers: partnerHeaders(),
      timeout: 10_000,
      retry: 0,
    })
    return response.status >= 200 && response.status < 300
  } catch (error) {
    console.error('[partner-api] could not post the lead:', (error as Error)?.message ?? error)
    return false
  }
}

function partnerHeaders(): Record<string, string> {
  const key = partnerApiKey()
  return key ? { authorization: `Bearer ${key}` } : {}
}