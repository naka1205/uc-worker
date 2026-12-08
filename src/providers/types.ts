import type { UcEnv } from '../env'

export const SUPPORTED_PROVIDERS = ['qq', 'wechat', 'google', 'steam', 'apple'] as const

export type AuthProvider = (typeof SUPPORTED_PROVIDERS)[number]

export function isAuthProvider(value: string): value is AuthProvider {
  return (SUPPORTED_PROVIDERS as readonly string[]).includes(value)
}

export interface NormalizedOAuthProfile {
  provider: AuthProvider
  openid: string
  unionid: string | null
  nickname: string
  avatarUrl: string | null
  email: string | null
}

export type ProviderErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_DENIED'
  | 'PROVIDER_INVALID_CALLBACK'
  | 'PROVIDER_UPSTREAM_FAILED'

export class OAuthProviderExchangeError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'OAuthProviderExchangeError'
  }
}

export interface OAuthProviderAdapter {
  readonly provider: AuthProvider
  readonly displayLabel: string
  hasCredentials(env: UcEnv): boolean
  isMockMode(env: UcEnv, requestUrl?: string): boolean
  buildAuthorizeUrl(ctx: {
    env: UcEnv
    requestUrl: string
    redirectUri: string
    state: string
  }): string
  exchangeCallbackForProfile(ctx: {
    env: UcEnv
    requestUrl: string
    redirectUri: string
    params: URLSearchParams
  }): Promise<NormalizedOAuthProfile>
}

export function sanitizeDisplayNickname(raw: string | undefined | null, fallback: string): string {
  if (!raw) return fallback
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 64)
  return cleaned || fallback
}
