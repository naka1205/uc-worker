import { Hono, type Context } from 'hono'
import { getClientIp, resolvePublicOrigin, type UcBindings } from '../env'
import { logJson } from '../lib/logger'
import { checkRateLimit } from '../lib/rate-limit'
import { getProviderAdapter } from '../providers'
import { OAuthProviderExchangeError } from '../providers/types'
import { GameRegistryError, isValidGameNonce, resolveGameCallbackUrl } from '../registry/games'
import { consumeOAuthState, issueOAuthState } from '../services/state-service'
import { issueAuthTicket } from '../services/ticket-service'

function escapeHtmlAttr(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

async function extractCallbackParams(c: Context<UcBindings>): Promise<URLSearchParams> {
  const url = new URL(c.req.url)
  const merged = new URLSearchParams(url.search)

  if (c.req.method === 'POST') {
    const ct = (c.req.header('content-type') ?? '').toLowerCase()
    if (ct.includes('application/x-www-form-urlencoded')) {
      const bodyText = await c.req.text()
      const formParams = new URLSearchParams(bodyText)
      formParams.forEach((v, k) => merged.set(k, v))
    } else if (ct.includes('multipart/form-data')) {
      const fd = await c.req.raw.formData()
      fd.forEach((v, k) => {
        if (typeof v === 'string') merged.set(k, v)
      })
    }
  }

  return merged
}

export function createOAuthRoutes() {
  const app = new Hono<UcBindings>()

  app.get('/oauth/:provider/start', async (c) => {
    c.header('Cache-Control', 'no-store, max-age=0')

    const adapter = getProviderAdapter(c.req.param('provider'))
    if (!adapter) {
      return c.json(
        { ok: false, code: 'UNKNOWN_PROVIDER', error: 'Unsupported OAuth provider' },
        404
      )
    }

    const gameId = c.req.query('game')?.trim() ?? ''
    const nonce = c.req.query('nonce')?.trim() ?? ''
    if (!isValidGameNonce(nonce)) {
      return c.json(
        {
          ok: false,
          code: 'INVALID_NONCE',
          error: 'Parameter "nonce" must be 16-128 URL-safe characters'
        },
        400
      )
    }

    // Validate gameId & destination callback domain BEFORE redirecting player to external IdP
    try {
      resolveGameCallbackUrl(c.env, gameId, adapter.provider)
    } catch (err) {
      if (err instanceof GameRegistryError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.status)
      }
      throw err
    }

    const clientIp = getClientIp(c.req.raw)
    const rl = await checkRateLimit({
      env: c.env,
      bucket: `oauth_start_${adapter.provider}`,
      clientIp,
      limit: 30,
      windowSec: 60
    })
    if (!rl.allowed) {
      return c.json(
        {
          ok: false,
          code: 'RATE_LIMITED',
          error: 'Too many authorization attempts, please slow down'
        },
        429
      )
    }

    if (!adapter.isMockMode(c.env, c.req.url) && !adapter.hasCredentials(c.env)) {
      return c.json(
        {
          ok: false,
          code: 'OAUTH_PROVIDER_NOT_CONFIGURED',
          error: `OAuth provider "${adapter.provider}" is not configured`
        },
        503
      )
    }

    const state = await issueOAuthState(c.env, {
      provider: adapter.provider,
      gameId,
      nonce,
      clientIp
    })

    const publicOrigin = resolvePublicOrigin(c.env, c.req.url)
    const redirectUri = `${publicOrigin}/back/${adapter.provider}`
    const authorizeUrl = adapter.buildAuthorizeUrl({
      env: c.env,
      requestUrl: c.req.url,
      redirectUri,
      state
    })

    logJson('info', 'oauth start redirect', {
      traceId: c.get('traceId'),
      provider: adapter.provider,
      gameId
    })

    return c.redirect(authorizeUrl, 302)
  })

  // Local development mock authorization page — strictly returns 404 in production or non-local hosts
  app.get('/oauth/:provider/mock-authorize', (c) => {
    c.header('Cache-Control', 'no-store, max-age=0')

    const adapter = getProviderAdapter(c.req.param('provider'))
    if (!adapter || !adapter.isMockMode(c.env, c.req.url)) {
      return c.json({ ok: false, code: 'NOT_FOUND', error: 'Mock OAuth disabled' }, 404)
    }

    const state = c.req.query('state') ?? ''
    const code = c.req.query('code') ?? `local_${adapter.provider}_001`
    const approveHref = `/back/${adapter.provider}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
    const denyHref = `/back/${adapter.provider}?error=access_denied&state=${encodeURIComponent(state)}`

    return c.html(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>本地 ${escapeHtmlAttr(adapter.displayLabel)} 模拟授权 (uc-worker)</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:72px auto;padding:24px;line-height:1.6">` +
        `<h2>本地 ${escapeHtmlAttr(adapter.displayLabel)} 模拟授权</h2>` +
        `<p>当前处于 <code>uc-worker</code> 本地开发联调模式（<code>OAUTH_MOCK=true</code>，生产环境物理关闭）。</p>` +
        `<p><a href="${escapeHtmlAttr(approveHref)}" style="display:inline-block;padding:10px 18px;background:#111;color:#fff;text-decoration:none;border-radius:6px;margin-right:12px">同意模拟授权</a>` +
        `<a href="${escapeHtmlAttr(denyHref)}" style="display:inline-block;padding:10px 18px;border:1px solid #888;color:#333;text-decoration:none;border-radius:6px">取消授权</a></p>` +
        `</body></html>`
    )
  })

  const handleCallback = async (c: Context<UcBindings>) => {
    c.header('Cache-Control', 'no-store, max-age=0')
    c.header('Referrer-Policy', 'no-referrer')

    const adapter = getProviderAdapter(c.req.param('provider'))
    if (!adapter) {
      return c.json(
        { ok: false, code: 'UNKNOWN_PROVIDER', error: 'Unsupported OAuth provider' },
        404
      )
    }

    const params = await extractCallbackParams(c)
    const state = params.get('state')?.trim() ?? ''
    if (!state) {
      return c.json(
        { ok: false, code: 'CSRF_STATE_INVALID', error: 'Missing OAuth state parameter' },
        400
      )
    }

    const stateEntry = await consumeOAuthState(c.env, state)
    if (!stateEntry || stateEntry.provider !== adapter.provider) {
      return c.json(
        {
          ok: false,
          code: 'CSRF_STATE_INVALID',
          error: 'OAuth state missing, expired, mismatched, or replayed'
        },
        400
      )
    }

    let callbackUrl: URL
    try {
      callbackUrl = resolveGameCallbackUrl(c.env, stateEntry.gameId, adapter.provider)
    } catch (err) {
      if (err instanceof GameRegistryError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.status)
      }
      throw err
    }

    if (!adapter.isMockMode(c.env, c.req.url) && !adapter.hasCredentials(c.env)) {
      return c.json(
        {
          ok: false,
          code: 'OAUTH_PROVIDER_NOT_CONFIGURED',
          error: `OAuth provider "${adapter.provider}" is not configured`
        },
        503
      )
    }

    const publicOrigin = resolvePublicOrigin(c.env, c.req.url)
    const redirectUri = `${publicOrigin}/back/${adapter.provider}`

    let profile
    try {
      profile = await adapter.exchangeCallbackForProfile({
        env: c.env,
        requestUrl: c.req.url,
        redirectUri,
        params
      })
    } catch (err) {
      const errCode =
        err instanceof OAuthProviderExchangeError ? err.code : 'PROVIDER_UPSTREAM_FAILED'
      logJson('warn', 'oauth callback exchange failed, redirecting error to game portal', {
        traceId: c.get('traceId'),
        provider: adapter.provider,
        gameId: stateEntry.gameId,
        errCode,
        detail: err instanceof Error ? err.message : String(err)
      })
      callbackUrl.searchParams.set('error', errCode)
      callbackUrl.searchParams.set('provider', adapter.provider)
      callbackUrl.searchParams.set('nonce', stateEntry.nonce)
      return c.redirect(callbackUrl.toString(), 302)
    }

    const ticket = await issueAuthTicket(c.env, {
      gameId: stateEntry.gameId,
      nonce: stateEntry.nonce,
      passportUid: null,
      profile
    })

    logJson('info', 'oauth ticket issued', {
      traceId: c.get('traceId'),
      provider: adapter.provider,
      gameId: stateEntry.gameId
    })

    callbackUrl.searchParams.set('ticket', ticket)
    return c.redirect(callbackUrl.toString(), 302)
  }

  app.get('/back/:provider', handleCallback)
  app.post('/back/:provider', handleCallback)

  return app
}
