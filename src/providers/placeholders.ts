import { canUseLocalDevBypass, isEnvTrue, resolvePublicOrigin, type UcEnv } from '../env'
import {
  OAuthProviderExchangeError,
  type AuthProvider,
  type NormalizedOAuthProfile,
  type OAuthProviderAdapter
} from './types'

function createReservedProviderAdapter(
  provider: Exclude<AuthProvider, 'qq'>,
  displayLabel: string
): OAuthProviderAdapter {
  return {
    provider,
    displayLabel,

    // Real production exchange for reserved providers is activated when their D5 adapter task lands;
    // fail-closed (false) in production so unactivated channels safely return 503 OAUTH_PROVIDER_NOT_CONFIGURED.
    hasCredentials(_env: UcEnv): boolean {
      return false
    },

    isMockMode(env: UcEnv, requestUrl?: string): boolean {
      if (!canUseLocalDevBypass(env, requestUrl)) {
        return false
      }
      return isEnvTrue(env.OAUTH_MOCK)
    },

    buildAuthorizeUrl({ env, requestUrl, redirectUri, state }): string {
      if (this.isMockMode(env, requestUrl)) {
        const origin = resolvePublicOrigin(env, requestUrl)
        const mockUrl = new URL(`${origin}/oauth/${provider}/mock-authorize`)
        mockUrl.searchParams.set('state', state)
        mockUrl.searchParams.set('redirect_uri', redirectUri)
        return mockUrl.toString()
      }
      throw new OAuthProviderExchangeError(
        'PROVIDER_NOT_CONFIGURED',
        `Provider "${provider}" is not activated yet`
      )
    },

    async exchangeCallbackForProfile({ env, requestUrl, params }): Promise<NormalizedOAuthProfile> {
      const upstreamErr = params.get('error')?.trim()
      if (upstreamErr && !params.get('code')) {
        throw new OAuthProviderExchangeError(
          'PROVIDER_DENIED',
          `Player cancelled or denied ${provider} authorization`
        )
      }
      const code = params.get('code')?.trim() ?? ''
      if (!code) {
        throw new OAuthProviderExchangeError(
          'PROVIDER_INVALID_CALLBACK',
          `Missing ${provider} authorization code`
        )
      }
      if (this.isMockMode(env, requestUrl)) {
        const cleanCode = code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'demo'
        const upper = provider.toUpperCase()
        return {
          provider,
          openid: `MOCK_${upper}_OPENID_${cleanCode}`,
          unionid: provider === 'wechat' ? `MOCK_WECHAT_UNION_${cleanCode}` : null,
          nickname: `${displayLabel}_${cleanCode.slice(0, 8)}`,
          avatarUrl: null,
          email: provider === 'google' || provider === 'apple' ? `${cleanCode}@example.test` : null
        }
      }
      throw new OAuthProviderExchangeError(
        'PROVIDER_NOT_CONFIGURED',
        `Provider "${provider}" is not activated yet`
      )
    }
  }
}

export const wechatProviderAdapter = createReservedProviderAdapter('wechat', '微信用户')
export const googleProviderAdapter = createReservedProviderAdapter('google', 'Google玩家')
export const steamProviderAdapter = createReservedProviderAdapter('steam', 'Steam玩家')
export const appleProviderAdapter = createReservedProviderAdapter('apple', 'Apple玩家')
