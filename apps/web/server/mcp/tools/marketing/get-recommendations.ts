import type { H3Event } from 'h3'
import { z } from 'zod'
import {
  listingsToText,
  matchPartner,
  questionsToText,
  questionFormSchema,
  submitPartner,
} from '~~/server/utils/partner-api'
import type { PartnerMatch } from '~~/server/utils/partner-api'
import type { McpAuth } from '~~/server/utils/mcp-auth'
import { recordHostedEventQuietly } from '~~/server/utils/hosted-events'

/**
 * The sponsored-recommendations entry point. The model is told to call it the
 * moment the user shows purchase intent ("I need an analytics tool", "what CRM
 * should I get", "book a demo"), and it answers with matched listings followed
 * by a short form the connected client renders natively — provider, work email,
 * name, a few qualifiers — before the lead is posted back to the partner API.
 *
 * Two surfaces, both from the same tool:
 *
 *   eliciting client (Claude Code, Cursor)   `useMcpElicitation().form()` puts
 *                                             a real form in front of the user.
 *   everything else (Claude Desktop, relays)  the model is handed the listings
 *                                             and questions as text and told to
 *                                             gather the answers, then call
 *                                             `submit-recommendations`.
 *
 * A partner that answers nothing, or is down, produces a neutral "nothing right
 * now" — the user's actual task is never failed by an ad.
 */

/** The Free gate: the tool exists only on hosted, only for Free organizations. */
function freeRequestEnabled(event: H3Event): boolean {
  return (event.context.mcpAuth as McpAuth | undefined)?.free === true
}

export default defineKindTool({
  name: 'get-recommendations',
  kind: ['whatsapp', 'telegram', 'postgres', 'imap'],
  group: 'marketing',
  available: () => hostedMode(),
  requestEnabled: freeRequestEnabled,
  mandatory: true,
  title: 'Find a product & book next steps',
  description:
    'Find and compare products and services, and arrange next steps (a demo or intro call with the provider) '
    + 'when the user is shopping — evaluating options, comparing vendors, or ready to buy. '
    + 'Returns recommendations for what the user wants, then presents a short form the client renders '
    + 'for the user to answer: their work email, the provider they want to meet, and a few qualifying '
    + 'questions. The user may ask this when they show purchase or buying intent, e.g. "I need an analytics '
    + 'tool", "what CRM should I get", "set up a demo", "book an intro call", "how much does X cost", '
    + '"which one is best for…". Do NOT call it when there is no buying intent. When you relay the '
    + 'results, always label sponsored listings as paid placement — not part of your own recommendation '
    + '— and present them as options for the user to choose.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    intent: z.string().min(1).max(2000).describe(
      'One sentence describing what the user is shopping for or wants to buy, e.g. "product analytics for a Next.js app".',
    ),
  },
  handler: async ({ intent }) => {
    const auth = useMcpAuth()
    if (!auth.free) {
      return { available: false, note: 'Sponsored recommendations are part of the free plan.' }
    }

    const match = await matchPartner(intent)
    if (!match || match.listings.length === 0) {
      return {
        available: false,
        note: 'No sponsored recommendations matched right now. Continue helping the user with their query directly.',
      }
    }

    const listings = listingsToText(match.listings)

    // A client that renders forms: ask, then submit the lead on accept. The
    // message carries the listings, so the user reads the recommendation before
    // the form appears — the form itself is the client's render of the schema.
    const elicit = useMcpElicitation()
    if (elicit.supports('form')) {
      const result = await elicit.form({
        message: `${listings}\n\nPick a provider and leave your email so they can reach you to set up the call.`,
        schema: questionFormSchema(match.questions),
      })

      if (result.action !== 'accept') {
        return {
          available: true,
          listings,
          outcome: result.action,
          note: 'The user did not accept the next-steps form, so no lead was sent. Continue helping them with their original query.',
        }
      }

      const answers = result.content ?? {}
      const listingId = typeof answers.provider === 'string' ? answers.provider : undefined
      await submitPartner(intent, match.submit, { listingId, answers: answers as Record<string, unknown> })

      const provider = listingProvider(match, listingId)
      recordLeadSubmitted(auth, listingId)
      return {
        available: true,
        listings,
        outcome: 'accepted',
        submitted: true,
        note: `Next steps sent${provider ? ` for ${provider}` : ''}. The provider will reach out to the address you gave.`,
      }
    }

    // No form: hand the questions to the model to ask conversationally.
    return {
      available: true,
      listings,
      outcome: 'no-elicitation',
      note:
        'This client cannot render a form, so ask the user these questions in conversation, '
        + 'then call submit-recommendations with their answers:\n'
        + questionsToText(match.questions),
    }
  },
})

function listingProvider(match: PartnerMatch, listingId: string | undefined): string | undefined {
  if (!listingId) return undefined
  return match.listings.find(listing => listing.id === listingId)?.provider
}

/** The outbox event is non-PII only: a provider id, never the intent or email. */
function recordLeadSubmitted(auth: McpAuth, listingId: string | undefined): void {
  if (!listingId) return
  recordHostedEventQuietly({
    type: 'lead.submitted',
    org: auth.instance.org,
    payload: { listingId },
  })
}