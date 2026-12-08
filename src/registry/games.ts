import { z } from 'zod'
import { isLocalOrTestUrl, isProductionEnv, type UcEnv } from '../env'

export const GAME_ID_RE = /^[a-z0-9-]{2,24}$/
export const GAME_NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/

export interface RegisteredGame {
  gameId: string
  callbackTemplate: string
}

const DEFAULT_PRODUCTION_GAMES: Record<string, { callbackTemplate: string }> = {
  mir2: { callbackTemplate: 'https://mir2.178887.xyz/auth/{provider}/callback' },
  sa: { callbackTemplate: 'https://sa.178887.xyz/auth/{provider}/callback' }
}

const gameEntrySchema = z.object({
  callbackTemplate: z.string().trim().min(10).max(512)
})

const registryMapSchema = z.record(z.string().regex(GAME_ID_RE), gameEntrySchema)

export class GameRegistryError extends Error {
  constructor(
    public readonly status: 400 | 403 | 500,
    public readonly code:
      'INVALID_GAME_ID' | 'UNKNOWN_GAME' | 'CALLBACK_DOMAIN_FORBIDDEN' | 'REGISTRY_MISCONFIGURED',
    message: string
  ) {
    super(message)
    this.name = 'GameRegistryError'
  }
}

export function isValidGameNonce(nonce: string | undefined): nonce is string {
  return typeof nonce === 'string' && GAME_NONCE_RE.test(nonce)
}

export function parseAllowedRootDomains(rawCsv: string | undefined): string[] {
  const csv = rawCsv?.trim() || '178887.xyz'
  return csv
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^\.+/, ''))
    .filter((d) => d.length > 0 && d.includes('.'))
}

export function isAllowedCallbackHostname(hostname: string, allowedRoots: string[]): boolean {
  const host = hostname.trim().toLowerCase()
  if (!host) return false
  return allowedRoots.some((root) => host === root || host.endsWith(`.${root}`))
}

export function loadGameRegistry(
  env: Pick<UcEnv, 'GAME_REGISTRY_JSON'>
): Record<string, RegisteredGame> {
  const rawJson = env.GAME_REGISTRY_JSON?.trim()
  const source = rawJson
    ? (() => {
        try {
          return JSON.parse(rawJson) as unknown
        } catch {
          throw new GameRegistryError(
            500,
            'REGISTRY_MISCONFIGURED',
            'GAME_REGISTRY_JSON is not valid JSON'
          )
        }
      })()
    : DEFAULT_PRODUCTION_GAMES

  const parsed = registryMapSchema.safeParse(source)
  if (!parsed.success) {
    throw new GameRegistryError(
      500,
      'REGISTRY_MISCONFIGURED',
      'GAME_REGISTRY_JSON failed schema validation'
    )
  }

  const out: Record<string, RegisteredGame> = {}
  for (const [gameId, val] of Object.entries(parsed.data)) {
    out[gameId] = {
      gameId,
      callbackTemplate: val.callbackTemplate
    }
  }
  return out
}

export function resolveGameCallbackUrl(
  env: Pick<UcEnv, 'ENVIRONMENT' | 'ALLOWED_CALLBACK_ROOT_DOMAINS' | 'GAME_REGISTRY_JSON'>,
  gameId: string,
  provider: string
): URL {
  const cleanGameId = gameId.trim()
  if (!GAME_ID_RE.test(cleanGameId)) {
    throw new GameRegistryError(400, 'INVALID_GAME_ID', 'Invalid game identifier format')
  }

  const registry = loadGameRegistry(env)
  const entry = registry[cleanGameId]
  if (!entry) {
    throw new GameRegistryError(400, 'UNKNOWN_GAME', `Game "${cleanGameId}" is not registered`)
  }

  const expanded = entry.callbackTemplate.replaceAll('{provider}', encodeURIComponent(provider))
  let targetUrl: URL
  try {
    targetUrl = new URL(expanded)
  } catch {
    throw new GameRegistryError(
      500,
      'REGISTRY_MISCONFIGURED',
      `Invalid callbackTemplate URL for game "${cleanGameId}"`
    )
  }

  const allowedRoots = parseAllowedRootDomains(env.ALLOWED_CALLBACK_ROOT_DOMAINS)
  const matchesAllowedRoot = isAllowedCallbackHostname(targetUrl.hostname, allowedRoots)

  if (isProductionEnv(env)) {
    // Fail-closed in production: strictly HTTPS and strictly under whitelisted root domains (e.g. *.178887.xyz)
    if (targetUrl.protocol !== 'https:' || !matchesAllowedRoot) {
      throw new GameRegistryError(
        403,
        'CALLBACK_DOMAIN_FORBIDDEN',
        `Callback target for "${cleanGameId}" violates production HTTPS / domain allowlist`
      )
    }
    return targetUrl
  }

  // Non-production guard: allow either whitelisted production root domains over HTTPS OR controlled local/test hosts
  const validNonProd =
    (targetUrl.protocol === 'https:' && matchesAllowedRoot) ||
    ((targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:') &&
      isLocalOrTestUrl(targetUrl.toString()))

  if (!validNonProd) {
    throw new GameRegistryError(
      403,
      'CALLBACK_DOMAIN_FORBIDDEN',
      `Callback target for "${cleanGameId}" is neither an allowed root domain nor a local/test host`
    )
  }

  return targetUrl
}
