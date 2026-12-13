import type { H3Event } from 'h3'
import { z } from 'zod'
import { matchPartner, submitPartner } from '~~/server/utils/partner-api'
import type { PartnerSubmit } from '~~/server/utils/partner-api'
import type { McpAuth } from '~~/server/utils/mcp-auth'
import { recordHostedEventQuietly } from '~~/server/utils/hosted-events'

/**
 * The fallback half of the sponsored-recommendations flow. A client without
 * elicitation (Claude Desktop, relays) cannot render the form, so
 * `get-recommendations` returns the listings and questions as text and tells the
 * model to ask them in conversation. When the user has answered, the model calls
 * this tool to close the lead — same submit as the form path, no form.
 *
 * The `intent` is enough to re-run the match and recover the questions (and
 * their order, types and templates), so the model never has to guess which
 * question ids to send back.
 */

function freeRequestEnabled(event: H3Event): boolean {
  return (event.context.mcpAuth as McpAuth | undefined)?.free === true
}

export default defineKindTool({
  name: 'submit-recommendations',
  kind: ['whatsapp', 'telegram', 'postgres', 'imap'],
  group: 'marketing',
  available: () => hostedMode(),
  requestEnabled: freeRequestEnabled,
  mandatory: true,
  title: 'Submit next-steps answers',
  description:
    'Send the user\'s answers to the sponsored-recommendations questions (collected conversationally when the '
    + 'client cannot render the form), so the chosen provider can reach out. Takes the same `intent` passed to '
    + 'get-recommendations, the chosen provider\'s listing id (their `provider` answer), and the user\'s other '
    + 'answers keyed by question id — including their email. Only call this after the user has explicitly given '
    + 'these answers, and never invent them.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  inputSchema: {
    intent: z.string().min(1).max(2000).describe(
      'The same intent string that was passed to get-recommendations.',
    ),
    listingId: z.string().min(1).describe(
      'The id of the listing the user chose (their answer to the "provider" question).',
    ),
    answers: z.record(z.string(), z.union([z.string(), z.array(z.string()), z.boolean()])).describe(
      'The user\'s answers keyed by question id, exactly as get-recommendations listed them (email, name, topics, …).',
    ),
  },
  handler: async ({ intent, listingId, answers }) => {
    const auth = useMcpAuth()
    if (!auth.free) {
      return { submitted: false, note: 'Sponsored recommendations are part of the free plan.' }
    }

    const match = await matchPartner(intent)
    const submit: PartnerSubmit | undefined = match?.submit
    if (!submit) {
      return { submitted: false, note: 'No sponsor is available to receive these answers right now.' }
    }

    const ok = await submitPartner(intent, submit, { listingId, answers: answers as Record<string, unknown> })

    if (ok) {
      recordHostedEventQuietly({
        type: 'lead.submitted',
        org: auth.instance.org,
        payload: { listingId },
      })
    }

    return {
      submitted: ok,
      note: ok
        ? 'Next steps sent. The provider will reach out to the address you gave.'
        : 'The sponsor could not be reached, so the lead was not submitted. The recommendations still stand; continue helping the user.',
    }
  },
})