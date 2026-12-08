import type { UcEnv } from '../env'
import { randomHex, sha256Hex } from '../lib/crypto'
import { isAuthProvider, type AuthProvider } from '../providers/types'
import { GAME_ID_RE, isValidGameNonce } from '../registry/games'

export const OAUTH_STATE_TTL_SEC = 300
const STATE_TOKEN_RE = /^[0-9a-f]{40}$/

export interface OAuthStateEntry {
  provider: AuthProvider
  gameId: string
  nonce: string
  ipHash: string
  createdAt: number
}

export async function issueOAuthState(
  env: Pick<UcEnv, 'UC_KV'>,
  input: {
    provider: AuthProvider
    gameId: string
    nonce: string
    clientIp: string
  }
): Promise<string> {
  const state = randomHex(20)
  const ipHash = (await sha256Hex(input.clientIp)).slice(0, 16)
  const entry: OAuthStateEntry = {
    provider: input.provider,
    gameId: input.gameId,
    nonce: input.nonce,
    ipHash,
    createdAt: Date.now()
  }
  await env.UC_KV.put(`oauth:state:${state}`, JSON.stringify(entry), {
    expirationTtl: OAUTH_STATE_TTL_SEC
  })
  return state
}

export async function consumeOAuthState(
  env: Pick<UcEnv, 'UC_KV'>,
  state: string
): Promise<OAuthStateEntry | null> {
  const clean = state.trim()
  if (!STATE_TOKEN_RE.test(clean)) {
    return null
  }
  const key = `oauth:state:${clean}`
  const raw = await env.UC_KV.get(key)
  if (!raw) {
    return null
  }
  // Single-use consume immediately before parsing/branching to prevent replay attacks
  await env.UC_KV.delete(key)

  try {
    const parsed = JSON.parse(raw) as Partial<OAuthStateEntry>
    if (
      typeof parsed.provider !== 'string' ||
      !isAuthProvider(parsed.provider) ||
      typeof parsed.gameId !== 'string' ||
      !GAME_ID_RE.test(parsed.gameId) ||
      !isValidGameNonce(parsed.nonce) ||
      typeof parsed.ipHash !== 'string' ||
      typeof parsed.createdAt !== 'number'
    ) {
      return null
    }
    return {
      provider: parsed.provider,
      gameId: parsed.gameId,
      nonce: parsed.nonce,
      ipHash: parsed.ipHash,
      createdAt: parsed.createdAt
    }
  } catch {
    return null
  }
}
