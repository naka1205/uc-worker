import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UcEnv } from '../src/env'
import worker, { UcAuthRpc } from '../src/index'
import { hmacSha256Hex, sha256Hex } from '../src/lib/crypto'
import { checkRateLimit } from '../src/lib/rate-limit'
import { buildUcS2sCanonical } from '../src/lib/s2s-auth'

const PROD_GAME_REGISTRY = JSON.stringify({
  mir2: { callbackTemplate: 'https://mir2.178887.xyz/auth/{provider}/callback' },
  sa: { callbackTemplate: 'https://sa.178887.xyz/auth/{provider}/callback' }
})

function makeTestEnv(overrides: Partial<UcEnv> = {}): UcEnv {
  return {
    ...env,
    ...overrides
  } as UcEnv
}

function makeProdQqEnv(overrides: Partial<UcEnv> = {}): UcEnv {
  return makeTestEnv({
    ENVIRONMENT: 'production',
    UC_PUBLIC_ORIGIN: 'https://uc.uaauu.com',
    ALLOWED_CALLBACK_ROOT_DOMAINS: '178887.xyz',
    OAUTH_MOCK: 'false',
    GAME_REGISTRY_JSON: PROD_GAME_REGISTRY,
    QQ_APP_ID: '102030405',
    QQ_APP_KEY: 'qq_prod_app_secret_key_0123456789',
    ...overrides
  })
}

async function callWorker(req: Request, customEnv?: UcEnv): Promise<Response> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(req, customEnv ?? makeTestEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return res
}

function makeRpcInstance(customEnv: UcEnv): UcAuthRpc {
  const ctx = createExecutionContext()
  return new UcAuthRpc(ctx, customEnv)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('uc-worker multi-game headless OAuth broker & ticket service', () => {
  it('exposes clean headless status endpoints with strict anti-indexing and security headers', async () => {
    const healthRes = await callWorker(new Request('https://uc.uaauu.com/health'))
    expect(healthRes.status).toBe(200)
    expect(healthRes.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(healthRes.headers.get('strict-transport-security')).toContain('max-age=31536000')
    expect(healthRes.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await healthRes.json()).toEqual({ ok: true, service: 'uc-worker' })

    const rootRes = await callWorker(new Request('https://uc.uaauu.com/'))
    expect(rootRes.status).toBe(200)
    expect(await rootRes.json()).toEqual({
      ok: true,
      service: 'uc-worker',
      mode: 'headless-auth-broker'
    })

    const robotsRes = await callWorker(new Request('https://uc.uaauu.com/robots.txt'))
    expect(robotsRes.status).toBe(200)
    expect(await robotsRes.text()).toContain('Disallow: /')
  })

  it('supports multiple games (mir2 + sa) sharing https://uc.uaauu.com/back/qq and redeems single-use tickets via UcAuthRpc', async () => {
    const prodEnv = makeProdQqEnv()
    const capturedTokenRedirects: string[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      )
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/oauth2.0/token') {
        capturedTokenRedirects.push(url.searchParams.get('redirect_uri') ?? '')
        expect(url.searchParams.get('client_id')).toBe('102030405')
        expect(url.searchParams.get('fmt')).toBe('json')
        const code = url.searchParams.get('code')
        return Response.json({ access_token: `qq_at_${code}` })
      }
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/oauth2.0/me') {
        expect(url.searchParams.get('unionid')).toBe('1')
        return Response.json({
          client_id: '102030405',
          openid: 'QQ_OPENID_SHARED_PLAYER_1',
          unionid: 'UID_SHARED_PLAYER_1'
        })
      }
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/user/get_user_info') {
        return Response.json({
          ret: 0,
          nickname: '沙城族长',
          figureurl_qq_2: 'https://thirdqq.qlogo.cn/avatar_100.jpg'
        })
      }
      return new Response('unexpected upstream', { status: 500 })
    })

    // ---- Game 1: mir2 (mir2.178887.xyz) ----
    const mir2Nonce = 'mir2_browser_nonce_0123456789abcdef'
    const startMir2 = await callWorker(
      new Request(`https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=${mir2Nonce}`),
      prodEnv
    )
    expect(startMir2.status).toBe(302)
    const qqAuthMir2 = new URL(startMir2.headers.get('location')!)
    expect(qqAuthMir2.origin).toBe('https://graph.qq.com')
    expect(qqAuthMir2.searchParams.get('redirect_uri')).toBe('https://uc.uaauu.com/back/qq')
    const stateMir2 = qqAuthMir2.searchParams.get('state')!
    expect(stateMir2).toMatch(/^[0-9a-f]{40}$/)

    const backMir2 = await callWorker(
      new Request(`https://uc.uaauu.com/back/qq?code=code_mir2&state=${stateMir2}`),
      prodEnv
    )
    expect(backMir2.status).toBe(302)
    expect(backMir2.headers.get('referrer-policy')).toBe('no-referrer')
    expect(backMir2.headers.get('cache-control')).toContain('no-store')

    const mir2Cb = new URL(backMir2.headers.get('location')!)
    expect(`${mir2Cb.origin}${mir2Cb.pathname}`).toBe('https://mir2.178887.xyz/auth/qq/callback')
    // Ensure zero PII leaks in redirect query parameters
    expect(mir2Cb.searchParams.has('openid')).toBe(false)
    expect(mir2Cb.searchParams.has('nickname')).toBe(false)
    const mir2Ticket = mir2Cb.searchParams.get('ticket')!
    expect(mir2Ticket).toMatch(/^[0-9a-f]{48}$/)

    // ---- Game 2: sa (sa.178887.xyz) using the exact same https://uc.uaauu.com/back/qq callback ----
    const saNonce = 'sa_browser_nonce_fedcba9876543210'
    const startSa = await callWorker(
      new Request(`https://uc.uaauu.com/oauth/qq/start?game=sa&nonce=${saNonce}`),
      prodEnv
    )
    expect(startSa.status).toBe(302)
    const stateSa = new URL(startSa.headers.get('location')!).searchParams.get('state')!

    const backSa = await callWorker(
      new Request(`https://uc.uaauu.com/back/qq?code=code_sa&state=${stateSa}`),
      prodEnv
    )
    expect(backSa.status).toBe(302)
    const saCb = new URL(backSa.headers.get('location')!)
    expect(`${saCb.origin}${saCb.pathname}`).toBe('https://sa.178887.xyz/auth/qq/callback')
    const saTicket = saCb.searchParams.get('ticket')!

    expect(capturedTokenRedirects).toEqual([
      'https://uc.uaauu.com/back/qq',
      'https://uc.uaauu.com/back/qq'
    ])

    // ---- Service Binding RPC ticket consumption & single-use verification ----
    const rpc = makeRpcInstance(prodEnv)
    const consumedMir2 = await rpc.consumeTicket({ ticket: mir2Ticket, gameId: 'mir2' })
    expect(consumedMir2.ok).toBe(true)
    if (consumedMir2.ok) {
      expect(consumedMir2.data.gameId).toBe('mir2')
      expect(consumedMir2.data.nonce).toBe(mir2Nonce)
      expect(consumedMir2.data.passportUid).toBeNull()
      expect(consumedMir2.data.profile).toEqual({
        provider: 'qq',
        openid: 'QQ_OPENID_SHARED_PLAYER_1',
        unionid: 'UID_SHARED_PLAYER_1',
        nickname: '沙城族长',
        avatarUrl: 'https://thirdqq.qlogo.cn/avatar_100.jpg',
        email: null
      })
    }

    // Replaying the consumed ticket fails immediately
    const replayMir2 = await rpc.consumeTicket({ ticket: mir2Ticket, gameId: 'mir2' })
    expect(replayMir2).toEqual({
      ok: false,
      code: 'TICKET_INVALID_OR_EXPIRED',
      error: 'Ticket missing, expired, or already consumed'
    })

    // Cross-game ticket confusion attack: mir2 trying to redeem sa's ticket fails AND burns saTicket!
    const crossGameAttempt = await rpc.consumeTicket({ ticket: saTicket, gameId: 'mir2' })
    expect(crossGameAttempt.ok).toBe(false)
    if (!crossGameAttempt.ok) {
      expect(crossGameAttempt.code).toBe('TICKET_GAME_MISMATCH')
    }
    const afterBurnAttempt = await rpc.consumeTicket({ ticket: saTicket, gameId: 'sa' })
    expect(afterBurnAttempt.ok).toBe(false)
    if (!afterBurnAttempt.ok) {
      expect(afterBurnAttempt.code).toBe('TICKET_INVALID_OR_EXPIRED')
    }
  })

  it('blocks state replay, cross-provider state confusion, and handles user cancellation & POST form_post callbacks', async () => {
    const devEnv = makeTestEnv()
    const nonce = 'local_dev_nonce_1234567890abcdef'

    // 1. Start local mock QQ flow
    const startRes = await callWorker(
      new Request(`http://127.0.0.1:8790/oauth/qq/start?game=mir2&nonce=${nonce}`),
      devEnv
    )
    expect(startRes.status).toBe(302)
    const mockAuthUrl = new URL(startRes.headers.get('location')!)
    expect(mockAuthUrl.pathname).toBe('/oauth/qq/mock-authorize')
    const state = mockAuthUrl.searchParams.get('state')!

    // Mock screen renders in local dev
    const mockPage = await callWorker(new Request(mockAuthUrl.toString()), devEnv)
    expect(mockPage.status).toBe(200)
    expect(await mockPage.text()).toContain('同意模拟授权')

    // 2. Cross-provider state confusion (/back/wechat with a state issued for qq) burns state & rejects 400
    const wrongProviderRes = await callWorker(
      new Request(`http://127.0.0.1:8790/back/wechat?code=abc&state=${state}`),
      devEnv
    )
    expect(wrongProviderRes.status).toBe(400)
    expect(((await wrongProviderRes.json()) as { code: string }).code).toBe('CSRF_STATE_INVALID')

    // State was burned on first lookup, so replaying on /back/qq also rejects 400
    const replayedStateRes = await callWorker(
      new Request(`http://127.0.0.1:8790/back/qq?code=abc&state=${state}`),
      devEnv
    )
    expect(replayedStateRes.status).toBe(400)

    // 3. User cancellation redirects back to game portal with ?error=PROVIDER_DENIED&nonce=...
    const startCancel = await callWorker(
      new Request(`http://127.0.0.1:8790/oauth/qq/start?game=mir2&nonce=${nonce}`),
      devEnv
    )
    const cancelState = new URL(startCancel.headers.get('location')!).searchParams.get('state')!
    const cancelCb = await callWorker(
      new Request(`http://127.0.0.1:8790/back/qq?error=access_denied&state=${cancelState}`),
      devEnv
    )
    expect(cancelCb.status).toBe(302)
    const cancelLoc = new URL(cancelCb.headers.get('location')!)
    expect(`${cancelLoc.origin}${cancelLoc.pathname}`).toBe(
      'http://127.0.0.1:8787/auth/qq/callback'
    )
    expect(cancelLoc.searchParams.get('error')).toBe('PROVIDER_DENIED')
    expect(cancelLoc.searchParams.get('nonce')).toBe(nonce)

    // 4. POST form_post callback (Sign in with Apple pattern) works in local mock mode
    const startApple = await callWorker(
      new Request(`http://127.0.0.1:8790/oauth/apple/start?game=sa&nonce=${nonce}`),
      devEnv
    )
    expect(startApple.status).toBe(302)
    const appleState = new URL(startApple.headers.get('location')!).searchParams.get('state')!
    const postForm = new URLSearchParams({ code: 'apple_form_code_1', state: appleState })
    const appleBack = await callWorker(
      new Request('http://127.0.0.1:8790/back/apple', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: postForm.toString()
      }),
      devEnv
    )
    expect(appleBack.status).toBe(302)
    const appleCbLoc = new URL(appleBack.headers.get('location')!)
    expect(`${appleCbLoc.origin}${appleCbLoc.pathname}`).toBe(
      'http://127.0.0.1:8788/auth/apple/callback'
    )
    const appleTicket = appleCbLoc.searchParams.get('ticket')!
    const appleConsumed = await makeRpcInstance(devEnv).consumeTicket({
      ticket: appleTicket,
      gameId: 'sa'
    })
    expect(appleConsumed.ok).toBe(true)
    if (appleConsumed.ok) {
      expect(appleConsumed.data.profile.provider).toBe('apple')
      expect(appleConsumed.data.profile.email).toBe('apple_form_code_1@example.test')
    }
  })

  it('enforces production Fail-Closed anti-bypass guards and blocks Open Redirect / fake domain suffixes', async () => {
    const nonce = 'prod_guard_nonce_0123456789abcdef'

    // 1. Even if OAUTH_MOCK="true" is accidentally left in production, mock mode is strictly disabled
    const misconfiguredProd = makeProdQqEnv({
      OAUTH_MOCK: 'true',
      QQ_APP_ID: '',
      QQ_APP_KEY: ''
    })
    const mockPageProd = await callWorker(
      new Request('http://127.0.0.1:8790/oauth/qq/mock-authorize'),
      misconfiguredProd
    )
    expect(mockPageProd.status).toBe(404)

    const startWithoutCreds = await callWorker(
      new Request(`https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=${nonce}`),
      misconfiguredProd
    )
    expect(startWithoutCreds.status).toBe(503)

    // Unactivated reserved provider (wechat) fails closed with 503 in production
    const wechatProd = await callWorker(
      new Request(`https://uc.uaauu.com/oauth/wechat/start?game=mir2&nonce=${nonce}`),
      makeProdQqEnv({ OAUTH_MOCK: 'true' })
    )
    expect(wechatProd.status).toBe(503)

    // 2. Non-local host in development also blocks OAUTH_MOCK
    const nonLocalDev = makeTestEnv({
      ENVIRONMENT: 'development',
      OAUTH_MOCK: 'true',
      QQ_APP_ID: '',
      QQ_APP_KEY: ''
    })
    const publicHostMock = await callWorker(
      new Request('https://uc.uaauu.com/oauth/qq/mock-authorize'),
      nonLocalDev
    )
    expect(publicHostMock.status).toBe(404)

    // 3. Unknown gameId, invalid nonce, http:// callback in prod, and fake domain suffix (evil178887.xyz) are all rejected
    const prodEnv = makeProdQqEnv({
      GAME_REGISTRY_JSON: JSON.stringify({
        mir2: { callbackTemplate: 'https://mir2.178887.xyz/auth/{provider}/callback' },
        insecure: { callbackTemplate: 'http://insecure.178887.xyz/auth/{provider}/callback' },
        fakesuffix: { callbackTemplate: 'https://evil178887.xyz/auth/{provider}/callback' },
        phishing: { callbackTemplate: 'https://attacker.org/auth/{provider}/callback' }
      })
    })

    const unknownGame = await callWorker(
      new Request(`https://uc.uaauu.com/oauth/qq/start?game=unknown&nonce=${nonce}`),
      prodEnv
    )
    expect(unknownGame.status).toBe(400)

    const shortNonce = await callWorker(
      new Request('https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=short'),
      prodEnv
    )
    expect(shortNonce.status).toBe(400)

    for (const badGame of ['insecure', 'fakesuffix', 'phishing']) {
      const res = await callWorker(
        new Request(`https://uc.uaauu.com/oauth/qq/start?game=${badGame}&nonce=${nonce}`),
        prodEnv
      )
      expect(res.status).toBe(403)
      expect(((await res.json()) as { code: string }).code).toBe('CALLBACK_DOMAIN_FORBIDDEN')
    }
  })

  it('verifies HMAC-SHA256 S2S HTTP ticket consumption, blocks nonce replay, and enforces per-game key scope', async () => {
    const s2sSecret = 'uc_s2s_mir2_shared_secret_0123456789abcdef'
    const testEnv = makeTestEnv({
      UC_S2S_KEYS_JSON: JSON.stringify({
        mir2_portal: { secret: s2sSecret, gameId: 'mir2' }
      })
    })
    const nonce = 's2s_flow_browser_nonce_1234567890'

    // Issue a ticket for mir2 and another for sa via local mock flow
    const issueForGame = async (gameId: 'mir2' | 'sa'): Promise<string> => {
      const start = await callWorker(
        new Request(`http://127.0.0.1:8790/oauth/qq/start?game=${gameId}&nonce=${nonce}`),
        testEnv
      )
      const st = new URL(start.headers.get('location')!).searchParams.get('state')!
      const cb = await callWorker(
        new Request(`http://127.0.0.1:8790/back/qq?code=user_${gameId}&state=${st}`),
        testEnv
      )
      return new URL(cb.headers.get('location')!).searchParams.get('ticket')!
    }

    const mir2Ticket = await issueForGame('mir2')
    const saTicket = await issueForGame('sa')

    const signS2sConsume = async (
      bodyObj: { ticket: string; gameId: string },
      reqNonce: string,
      secret = s2sSecret
    ) => {
      const rawBody = JSON.stringify(bodyObj)
      const timestamp = String(Math.floor(Date.now() / 1000))
      const canonical = buildUcS2sCanonical({
        method: 'POST',
        path: '/v1/internal/tickets/consume',
        query: '',
        timestamp,
        nonce: reqNonce,
        bodySha256: await sha256Hex(rawBody)
      })
      const sig = await hmacSha256Hex(secret, canonical)
      return new Request('https://uc.uaauu.com/v1/internal/tickets/consume', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-UC-Key-Id': 'mir2_portal',
          'X-UC-Timestamp': timestamp,
          'X-UC-Nonce': reqNonce,
          'X-UC-Signature': sig
        },
        body: rawBody
      })
    }

    // 1. Bad signature rejected with 401
    const badSigRes = await callWorker(
      await signS2sConsume(
        { ticket: mir2Ticket, gameId: 'mir2' },
        'req_nonce_bad_sig_0001',
        'wrong_secret_0123456789abcdef'
      ),
      testEnv
    )
    expect(badSigRes.status).toBe(401)

    // 2. Scope isolation: mir2_portal key trying to consume gameId="sa" rejected with 403 BEFORE touching saTicket
    const wrongScopeRes = await callWorker(
      await signS2sConsume({ ticket: saTicket, gameId: 'sa' }, 'req_nonce_scope_0002'),
      testEnv
    )
    expect(wrongScopeRes.status).toBe(403)
    expect(((await wrongScopeRes.json()) as { code: string }).code).toBe('S2S_GAME_SCOPE_FORBIDDEN')

    // 3. Valid S2S request consumes mir2Ticket
    const validNonce = 'req_nonce_valid_0003_abcdef'
    const okRes = await callWorker(
      await signS2sConsume({ ticket: mir2Ticket, gameId: 'mir2' }, validNonce),
      testEnv
    )
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      ok: true
      data: { gameId: string; nonce: string; profile: { openid: string } }
    }
    expect(okJson.ok).toBe(true)
    expect(okJson.data.gameId).toBe('mir2')
    expect(okJson.data.nonce).toBe(nonce)
    expect(okJson.data.profile.openid).toBe('MOCK_QQ_OPENID_user_mir2')

    // 4. Replaying the exact same S2S request nonce is blocked with 401 S2S_NONCE_REPLAYED
    const replayNonceRes = await callWorker(
      await signS2sConsume({ ticket: mir2Ticket, gameId: 'mir2' }, validNonce),
      testEnv
    )
    expect(replayNonceRes.status).toBe(401)
    expect(((await replayNonceRes.json()) as { code: string }).code).toBe('S2S_NONCE_REPLAYED')
  })

  it('prefers native RateLimit binding and degrades gracefully on KV write throttling', async () => {
    let calls = 0
    const nativeLimiter: RateLimit = {
      limit: async () => {
        calls++
        return { success: calls <= 2 }
      }
    }
    const r1 = await checkRateLimit({
      rateLimiter: nativeLimiter,
      bucket: 'oauth_start_qq',
      clientIp: '203.0.113.9',
      limit: 2,
      windowSec: 60
    })
    const r2 = await checkRateLimit({
      rateLimiter: nativeLimiter,
      bucket: 'oauth_start_qq',
      clientIp: '203.0.113.9',
      limit: 2,
      windowSec: 60
    })
    const r3 = await checkRateLimit({
      rateLimiter: nativeLimiter,
      bucket: 'oauth_start_qq',
      clientIp: '203.0.113.9',
      limit: 2,
      windowSec: 60
    })
    expect(r1.allowed).toBe(true)
    expect(r1.backend).toBe('native')
    expect(r2.allowed).toBe(true)
    expect(r3.allowed).toBe(false)

    // KV 429 write failure does not throw 500
    const faultyKv = {
      get: async () => '0',
      put: async () => {
        throw new Error('KV PUT 429 Too Many Requests')
      }
    } as unknown as KVNamespace
    const degraded = await checkRateLimit({
      kv: faultyKv,
      bucket: 'oauth_start_qq',
      clientIp: '203.0.113.10',
      limit: 5,
      windowSec: 60
    })
    expect(degraded.allowed).toBe(true)
    expect(degraded.backend).toBe('kv')
  })

  it('falls back cleanly to openid-only when Tencent QQ Connect returns 100048 no-unionid privilege or JSONP', async () => {
    const prodEnv = makeProdQqEnv()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      )
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/oauth2.0/token') {
        return new Response('access_token=qq_form_token_99&expires_in=7776000')
      }
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/oauth2.0/me') {
        if (url.searchParams.get('unionid') === '1') {
          return new Response(
            'callback( {"error":100048,"error_description":"The app has no unionid permission"} );'
          )
        }
        return new Response('callback( {"client_id":"102030405","openid":"QQ_OPENID_NO_UNION_1"} );')
      }
      if (url.origin === 'https://graph.qq.com' && url.pathname === '/user/get_user_info') {
        return Response.json({ ret: 0, nickname: '比奇散人' })
      }
      return new Response('unexpected', { status: 500 })
    })

    const startRes = await callWorker(
      new Request('https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=nonce_fallback_0123456789'),
      prodEnv
    )
    const state = new URL(startRes.headers.get('location')!).searchParams.get('state')!
    const backRes = await callWorker(
      new Request(`https://uc.uaauu.com/back/qq?code=qq_code_fb&state=${state}`),
      prodEnv
    )
    expect(backRes.status).toBe(302)
    const cbUrl = new URL(backRes.headers.get('location')!)
    const ticket = cbUrl.searchParams.get('ticket')!
    expect(ticket.length).toBeGreaterThanOrEqual(32)

    const rpc = makeRpcInstance(prodEnv)
    const redeemed = await rpc.consumeTicket({ ticket, gameId: 'mir2' })
    expect(redeemed.ok).toBe(true)
    if (redeemed.ok) {
      expect(redeemed.data.profile.openid).toBe('QQ_OPENID_NO_UNION_1')
      expect(redeemed.data.profile.unionid).toBeNull()
      expect(redeemed.data.profile.nickname).toBe('比奇散人')
    }
  })
})
