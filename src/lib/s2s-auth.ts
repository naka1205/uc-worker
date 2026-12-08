import { z } from 'zod'
import type { UcEnv } from '../env'
import { GAME_ID_RE } from '../registry/games'
import { hmacSha256Hex, sha256Hex, timingSafeStringEqual } from './crypto'

const NONCE_HEADER_RE = /^[A-Za-z0-9_-]{16,128}$/
const MAX_CLOCK_SKEW_SEC = 300

const s2sKeysSchema = z.record(
  z.string().min(3).max(64),
  z.object({
    secret: z.string().min(16).max(256),
    gameId: z.union([z.literal('*'), z.string().regex(GAME_ID_RE)])
  })
)

export interface S2sAuthResult {
  ok: true
  keyId: string
  boundGameId: string
}

export interface S2sAuthFailure {
  ok: false
  status: 401 | 403 | 503
  code:
    | 'S2S_NOT_CONFIGURED'
    | 'S2S_HEADERS_MISSING'
    | 'S2S_TIMESTAMP_EXPIRED'
    | 'S2S_NONCE_REPLAYED'
    | 'S2S_SIGNATURE_INVALID'
    | 'S2S_GAME_SCOPE_FORBIDDEN'
  error: string
}

export function buildUcS2sCanonical(input: {
  method: string
  path: string
  query: string
  timestamp: string
  nonce: string
  bodySha256: string
}): string {
  const sortedQuery = [...new URLSearchParams(input.query).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  return [
    input.method.toUpperCase(),
    input.path,
    sortedQuery,
    input.timestamp,
    input.nonce,
    input.bodySha256
  ].join('\n')
}

export async function verifyUcS2sRequest(opts: {
  env: Pick<UcEnv, 'UC_KV' | 'UC_S2S_KEYS_JSON'>
  request: Request
  rawBody: string
  requestedGameId: string
}): Promise<S2sAuthResult | S2sAuthFailure> {
  const rawKeys = opts.env.UC_S2S_KEYS_JSON?.trim()
  if (!rawKeys) {
    return {
      ok: false,
      status: 503,
      code: 'S2S_NOT_CONFIGURED',
      error: 'S2S ticket consumption keys are not configured'
    }
  }

  let parsedKeys: z.infer<typeof s2sKeysSchema>
  try {
    parsedKeys = s2sKeysSchema.parse(JSON.parse(rawKeys))
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'S2S_NOT_CONFIGURED',
      error: 'UC_S2S_KEYS_JSON configuration is invalid'
    }
  }

  const keyId = opts.request.headers.get('x-uc-key-id')?.trim() ?? ''
  const timestamp = opts.request.headers.get('x-uc-timestamp')?.trim() ?? ''
  const nonce = opts.request.headers.get('x-uc-nonce')?.trim() ?? ''
  const signature = opts.request.headers.get('x-uc-signature')?.trim() ?? ''

  if (!keyId || !timestamp || !nonce || !signature || !NONCE_HEADER_RE.test(nonce)) {
    return {
      ok: false,
      status: 401,
      code: 'S2S_HEADERS_MISSING',
      error: 'Missing or malformed X-UC-* S2S authentication headers'
    }
  }

  const tsSec = Number(timestamp)
  const nowSec = Math.floor(Date.now() / 1000)
  if (!Number.isInteger(tsSec) || Math.abs(nowSec - tsSec) > MAX_CLOCK_SKEW_SEC) {
    return {
      ok: false,
      status: 401,
      code: 'S2S_TIMESTAMP_EXPIRED',
      error: 'S2S timestamp outside +/- 300s allowed window'
    }
  }

  const keyEntry = parsedKeys[keyId]
  if (!keyEntry) {
    return {
      ok: false,
      status: 401,
      code: 'S2S_SIGNATURE_INVALID',
      error: 'Unknown S2S key identifier or invalid signature'
    }
  }

  const url = new URL(opts.request.url)
  const bodySha256 = await sha256Hex(opts.rawBody)
  const canonical = buildUcS2sCanonical({
    method: opts.request.method,
    path: url.pathname,
    query: url.search.replace(/^\?/, ''),
    timestamp,
    nonce,
    bodySha256
  })
  const expectedSig = await hmacSha256Hex(keyEntry.secret, canonical)
  const sigValid = await timingSafeStringEqual(signature, expectedSig)
  if (!sigValid) {
    return {
      ok: false,
      status: 401,
      code: 'S2S_SIGNATURE_INVALID',
      error: 'Unknown S2S key identifier or invalid signature'
    }
  }

  if (keyEntry.gameId !== '*' && keyEntry.gameId !== opts.requestedGameId) {
    return {
      ok: false,
      status: 403,
      code: 'S2S_GAME_SCOPE_FORBIDDEN',
      error: `S2S key "${keyId}" is not authorized to consume tickets for game "${opts.requestedGameId}"`
    }
  }

  const nonceKey = `s2s:nonce:${keyId}:${nonce}`
  const existing = await opts.env.UC_KV.get(nonceKey)
  if (existing !== null) {
    return {
      ok: false,
      status: 401,
      code: 'S2S_NONCE_REPLAYED',
      error: 'S2S request nonce has already been used'
    }
  }
  await opts.env.UC_KV.put(nonceKey, '1', { expirationTtl: MAX_CLOCK_SKEW_SEC + 60 })

  return {
    ok: true,
    keyId,
    boundGameId: keyEntry.gameId
  }
}
