import type { UcEnv } from '../env'
import { sha256Hex } from './crypto'
import { logJson } from './logger'

export interface CheckRateLimitOptions {
  env?: Pick<UcEnv, 'AUTH_RATE_LIMITER'> & { UC_KV?: KVNamespace }
  rateLimiter?: RateLimit
  kv?: KVNamespace
  bucket: string
  clientIp: string
  limit: number
  windowSec: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetAt: number
  backend: 'native' | 'kv'
}

export async function checkRateLimit(opts: CheckRateLimitOptions): Promise<RateLimitResult> {
  const windowId = Math.floor(Date.now() / 1000 / opts.windowSec)
  const ipHash = (await sha256Hex(opts.clientIp)).slice(0, 16)
  const resetAt = (windowId + 1) * opts.windowSec

  // 1. Prefer Cloudflare native RateLimit binding when available
  const nativeLimiter = opts.rateLimiter ?? opts.env?.AUTH_RATE_LIMITER
  if (nativeLimiter && typeof nativeLimiter.limit === 'function') {
    const outcome = await nativeLimiter.limit({ key: `${opts.bucket}:${ipHash}` })
    if (!outcome.success) {
      return { allowed: false, remaining: 0, resetAt, backend: 'native' }
    }
    return {
      allowed: true,
      remaining: Math.max(0, opts.limit - 1),
      resetAt,
      backend: 'native'
    }
  }

  // 2. Graceful fallback to UC_KV fixed-window counter
  const kv = opts.kv ?? opts.env?.UC_KV
  if (!kv) {
    return { allowed: true, remaining: opts.limit, resetAt, backend: 'kv' }
  }

  const key = `rl:${opts.bucket}:${ipHash}:${windowId}`
  let current = 0
  try {
    const currentRaw = await kv.get(key)
    const parsed = currentRaw ? Number(currentRaw) : 0
    current = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch (err) {
    logJson('warn', 'rate limit kv.get failed, degrading gracefully', {
      bucket: opts.bucket,
      error: err instanceof Error ? err.message : String(err)
    })
    return { allowed: true, remaining: opts.limit, resetAt, backend: 'kv' }
  }

  if (current >= opts.limit) {
    return { allowed: false, remaining: 0, resetAt, backend: 'kv' }
  }

  const next = current + 1
  try {
    await kv.put(key, String(next), { expirationTtl: Math.max(opts.windowSec + 10, 60) })
  } catch (err) {
    logJson('warn', 'rate limit kv.put throttled or failed, continuing without 500', {
      bucket: opts.bucket,
      error: err instanceof Error ? err.message : String(err)
    })
  }
  return { allowed: true, remaining: Math.max(0, opts.limit - next), resetAt, backend: 'kv' }
}
