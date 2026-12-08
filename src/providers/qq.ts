import { canUseLocalDevBypass, isEnvTrue, resolvePublicOrigin, type UcEnv } from '../env'
import {
  OAuthProviderExchangeError,
  sanitizeDisplayNickname,
  type NormalizedOAuthProfile,
  type OAuthProviderAdapter
} from './types'

function parseQqPayload(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed) as Record<string, unknown>
  }
  const jsonpMatch = /^callback\(\s*(\{[\s\S]*\})\s*\);?$/i.exec(trimmed)
  if (jsonpMatch?.[1]) {
    return JSON.parse(jsonpMatch[1]) as Record<string, unknown>
  }
  const params = new URLSearchParams(trimmed)
  const out: Record<string, unknown> = {}
  params.forEach((value, key) => {
    out[key] = value
  })
  return out
}

async function fetchQqMe(
  accessToken: string,
  withUnionId: boolean
): Promise<{ openid?: string; unionid?: string; error?: number | string }> {
  const meUrl = new URL('https://graph.qq.com/oauth2.0/me')
  meUrl.searchParams.set('access_token', accessToken)
  if (withUnionId) {
    meUrl.searchParams.set('unionid', '1')
  }
  meUrl.searchParams.set('fmt', 'json')

  const meRes = await fetch(meUrl.toString(), { signal: AbortSignal.timeout(8000) })
  if (!meRes.ok) {
    throw new OAuthProviderExchangeError(
      'PROVIDER_UPSTREAM_FAILED',
      `QQ me endpoint failed (${meRes.status})`
    )
  }
  const payload = parseQqPayload(await meRes.text())
  return {
    openid: typeof payload.openid === 'string' ? payload.openid : undefined,
    unionid: typeof payload.unionid === 'string' ? payload.unionid : undefined,
    error:
      typeof payload.error === 'number' || typeof payload.error === 'string'
        ? payload.error
        : undefined
  }
}

export const qqProviderAdapter: OAuthProviderAdapter = {
  provider: 'qq',
  displayLabel: 'QQ 互联',

  hasCredentials(env: UcEnv): boolean {
    return Boolean(env.QQ_APP_ID?.trim() && env.QQ_APP_KEY?.trim())
  },

  isMockMode(env: UcEnv, requestUrl?: string): boolean {
    if (!canUseLocalDevBypass(env, requestUrl)) {
      return false
    }
    return isEnvTrue(env.OAUTH_MOCK) && !this.hasCredentials(env)
  },

  buildAuthorizeUrl({ env, requestUrl, redirectUri, state }): string {
    if (this.isMockMode(env, requestUrl)) {
      const origin = resolvePublicOrigin(env, requestUrl)
      const mockUrl = new URL(`${origin}/oauth/qq/mock-authorize`)
      mockUrl.searchParams.set('state', state)
      mockUrl.searchParams.set('redirect_uri', redirectUri)
      return mockUrl.toString()
    }

    const appId = env.QQ_APP_ID?.trim() ?? ''
    const appKey = env.QQ_APP_KEY?.trim() ?? ''
    if (!appId || !appKey) {
      throw new OAuthProviderExchangeError(
        'PROVIDER_NOT_CONFIGURED',
        'QQ_APP_ID / QQ_APP_KEY are not configured'
      )
    }

    const url = new URL('https://graph.qq.com/oauth2.0/authorize')
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    url.searchParams.set('scope', 'get_user_info')
    return url.toString()
  },

  async exchangeCallbackForProfile({
    env,
    requestUrl,
    redirectUri,
    params
  }): Promise<NormalizedOAuthProfile> {
    const upstreamErr = params.get('error')?.trim() || params.get('usercancel')?.trim()
    if (upstreamErr && !params.get('code')) {
      throw new OAuthProviderExchangeError(
        'PROVIDER_DENIED',
        'Player cancelled or denied QQ authorization'
      )
    }

    const code = params.get('code')?.trim() ?? ''
    if (!code) {
      throw new OAuthProviderExchangeError(
        'PROVIDER_INVALID_CALLBACK',
        'Missing QQ authorization code'
      )
    }

    if (this.isMockMode(env, requestUrl)) {
      const cleanCode = code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'demo'
      return {
        provider: 'qq',
        openid: `MOCK_QQ_OPENID_${cleanCode}`,
        unionid: `MOCK_QQ_UNION_${cleanCode}`,
        nickname: `QQ玩家_${cleanCode.slice(0, 8)}`,
        avatarUrl: null,
        email: null
      }
    }

    const appId = env.QQ_APP_ID?.trim() ?? ''
    const appKey = env.QQ_APP_KEY?.trim() ?? ''
    if (!appId || !appKey) {
      throw new OAuthProviderExchangeError(
        'PROVIDER_NOT_CONFIGURED',
        'QQ_APP_ID / QQ_APP_KEY are not configured'
      )
    }

    // 1. Exchange authorization code for access_token (redirect_uri must match https://uc.uaauu.com/back/qq)
    const tokenUrl = new URL('https://graph.qq.com/oauth2.0/token')
    tokenUrl.searchParams.set('grant_type', 'authorization_code')
    tokenUrl.searchParams.set('client_id', appId)
    tokenUrl.searchParams.set('client_secret', appKey)
    tokenUrl.searchParams.set('code', code)
    tokenUrl.searchParams.set('redirect_uri', redirectUri)
    tokenUrl.searchParams.set('fmt', 'json')

    const tokenRes = await fetch(tokenUrl.toString(), { signal: AbortSignal.timeout(8000) })
    if (!tokenRes.ok) {
      throw new OAuthProviderExchangeError(
        'PROVIDER_UPSTREAM_FAILED',
        `QQ token exchange failed (${tokenRes.status})`
      )
    }
    const tokenJson = parseQqPayload(await tokenRes.text())
    const accessToken =
      typeof tokenJson.access_token === 'string' ? tokenJson.access_token.trim() : ''
    if (!accessToken) {
      const errDesc =
        typeof tokenJson.error_description === 'string'
          ? tokenJson.error_description
          : typeof tokenJson.msg === 'string'
            ? tokenJson.msg
            : 'QQ access_token missing'
      throw new OAuthProviderExchangeError('PROVIDER_UPSTREAM_FAILED', errDesc)
    }

    // 2. Fetch openid & unionid (gracefully fall back to openid-only if app lacks UnionID privilege 100048)
    let meJson = await fetchQqMe(accessToken, true)
    if (!meJson.openid) {
      meJson = await fetchQqMe(accessToken, false)
    }
    if (!meJson.openid) {
      throw new OAuthProviderExchangeError('PROVIDER_UPSTREAM_FAILED', 'QQ openid missing')
    }

    // 3. Fetch profile nickname & avatar (non-fatal fallback)
    const infoUrl = new URL('https://graph.qq.com/user/get_user_info')
    infoUrl.searchParams.set('access_token', accessToken)
    infoUrl.searchParams.set('oauth_consumer_key', appId)
    infoUrl.searchParams.set('openid', meJson.openid)

    let nickname = 'QQ玩家'
    let avatarUrl: string | null = null
    try {
      const infoRes = await fetch(infoUrl.toString(), { signal: AbortSignal.timeout(5000) })
      if (infoRes.ok) {
        const infoJson = parseQqPayload(await infoRes.text())
        if (infoJson.ret === 0 || infoJson.ret === '0') {
          const rawNick = typeof infoJson.nickname === 'string' ? infoJson.nickname : undefined
          const fig2 =
            typeof infoJson.figureurl_qq_2 === 'string' ? infoJson.figureurl_qq_2 : undefined
          const fig1 =
            typeof infoJson.figureurl_qq_1 === 'string' ? infoJson.figureurl_qq_1 : undefined
          nickname = sanitizeDisplayNickname(rawNick, 'QQ玩家')
          avatarUrl = fig2 || fig1 || null
        }
      }
    } catch {
      // Non-fatal profile fallback so avatar/nickname hiccups do not block player login
    }

    return {
      provider: 'qq',
      openid: meJson.openid,
      unionid: meJson.unionid ?? null,
      nickname,
      avatarUrl,
      email: null
    }
  }
}
