import { z } from 'zod'
import type { UcEnv } from '../env'
import { randomHex } from '../lib/crypto'
import { logJson } from '../lib/logger'
import { SUPPORTED_PROVIDERS, type NormalizedOAuthProfile } from '../providers/types'
import { GAME_ID_RE, GAME_NONCE_RE } from '../registry/games'

export const AUTH_TICKET_TTL_SEC = 60
const TICKET_TOKEN_RE = /^[0-9a-f]{48}$/

const storedTicketSchema = z.object({
  ticketVersion: z.literal(1),
  gameId: z.string().regex(GAME_ID_RE),
  nonce: z.string().regex(GAME_NONCE_RE),
  passportUid: z.string().min(1).max(128).nullable(),
  profile: z.object({
    provider: z.enum(SUPPORTED_PROVIDERS),
    openid: z.string().min(1).max(128),
    unionid: z.string().min(1).max(128).nullable(),
    nickname: z.string().min(1).max(64),
    avatarUrl: z.string().max(512).nullable(),
    email: z.string().max(128).nullable()
  }),
  issuedAt: z.number().int().positive()
})

export type StoredTicketEntry = z.infer<typeof storedTicketSchema>

export interface ConsumeTicketInput {
  ticket: string
  gameId: string
}

export interface ConsumedTicketPayload {
  gameId: string
  nonce: string
  passportUid: string | null
  profile: NormalizedOAuthProfile
  issuedAt: number
}

export type ConsumeTicketResult =
  | { ok: true; data: ConsumedTicketPayload }
  | {
      ok: false
      code: 'INVALID_INPUT' | 'TICKET_INVALID_OR_EXPIRED' | 'TICKET_GAME_MISMATCH'
      error: string
    }

export async function issueAuthTicket(
  env: Pick<UcEnv, 'UC_KV'>,
  input: {
    gameId: string
    nonce: string
    passportUid: string | null
    profile: NormalizedOAuthProfile
  }
): Promise<string> {
  const ticket = randomHex(24)
  const entry: StoredTicketEntry = {
    ticketVersion: 1,
    gameId: input.gameId,
    nonce: input.nonce,
    passportUid: input.passportUid,
    profile: input.profile,
    issuedAt: Date.now()
  }
  await env.UC_KV.put(`oauth:ticket:${ticket}`, JSON.stringify(entry), {
    expirationTtl: AUTH_TICKET_TTL_SEC
  })
  return ticket
}

export async function consumeAuthTicket(
  env: Pick<UcEnv, 'UC_KV'>,
  input: ConsumeTicketInput
): Promise<ConsumeTicketResult> {
  const cleanTicket = typeof input?.ticket === 'string' ? input.ticket.trim() : ''
  const cleanGameId = typeof input?.gameId === 'string' ? input.gameId.trim() : ''

  if (!TICKET_TOKEN_RE.test(cleanTicket) || !GAME_ID_RE.test(cleanGameId)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: 'Malformed ticket or gameId'
    }
  }

  const key = `oauth:ticket:${cleanTicket}`
  const raw = await env.UC_KV.get(key)
  if (!raw) {
    return {
      ok: false,
      code: 'TICKET_INVALID_OR_EXPIRED',
      error: 'Ticket missing, expired, or already consumed'
    }
  }

  // Always burn immediately on first lookup so probing or mismatched gameId cannot leave ticket alive
  await env.UC_KV.delete(key)

  let parsedEntry: StoredTicketEntry
  try {
    parsedEntry = storedTicketSchema.parse(JSON.parse(raw))
  } catch {
    return {
      ok: false,
      code: 'TICKET_INVALID_OR_EXPIRED',
      error: 'Corrupted ticket payload'
    }
  }

  if (parsedEntry.gameId !== cleanGameId) {
    logJson('warn', 'blocked cross-game ticket redemption attempt', {
      expectedGameId: cleanGameId,
      ticketGameId: parsedEntry.gameId,
      provider: parsedEntry.profile.provider
    })
    return {
      ok: false,
      code: 'TICKET_GAME_MISMATCH',
      error: `Ticket was not issued for game "${cleanGameId}"`
    }
  }

  return {
    ok: true,
    data: {
      gameId: parsedEntry.gameId,
      nonce: parsedEntry.nonce,
      passportUid: parsedEntry.passportUid,
      profile: parsedEntry.profile,
      issuedAt: parsedEntry.issuedAt
    }
  }
}
