export interface UcSecrets {
  readonly QQ_APP_ID?: string
  readonly QQ_APP_KEY?: string
  readonly UC_S2S_KEYS_JSON?: string
  readonly WECHAT_APP_ID?: string
  readonly WECHAT_APP_SECRET?: string
  readonly GOOGLE_CLIENT_ID?: string
  readonly GOOGLE_CLIENT_SECRET?: string
  readonly APPLE_CLIENT_ID?: string
  readonly APPLE_CLIENT_SECRET?: string
}

// Inherits Wrangler-generated bindings from worker-configuration.d.ts while keeping vars ergonomic across dev/test/prod
export type UcEnv = Omit<
  Env,
  | 'ENVIRONMENT'
  | 'OAUTH_MOCK'
  | 'AUTH_RATE_LIMITER'
  | 'UC_PUBLIC_ORIGIN'
  | 'ALLOWED_CALLBACK_ROOT_DOMAINS'
  | 'GAME_REGISTRY_JSON'
> & {
  readonly ENVIRONMENT?: string
  readonly OAUTH_MOCK?: string
  readonly AUTH_RATE_LIMITER?: RateLimit
  readonly UC_PUBLIC_ORIGIN?: string
  readonly ALLOWED_CALLBACK_ROOT_DOMAINS?: string
  readonly GAME_REGISTRY_JSON?: string
} & UcSecrets

export interface AppVariables {
  traceId: string
}

export type UcBindings = {
  Bindings: UcEnv
  Variables: AppVariables
}

export function isEnvTrue(value: string | undefined): boolean {
  return value === 'true' || value === '1'
}

export function isProductionEnv(env: Pick<UcEnv, 'ENVIRONMENT'>): boolean {
  return env.ENVIRONMENT?.trim().toLowerCase() === 'production'
}

export function isExplicitNonProductionEnv(env: Pick<UcEnv, 'ENVIRONMENT'>): boolean {
  const normalized = env.ENVIRONMENT?.trim().toLowerCase()
  return (
    normalized === 'development' ||
    normalized === 'dev' ||
    normalized === 'test' ||
    normalized === 'local'
  )
}

export function isLocalOrTestUrl(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host === '::1' ||
      host === 'example.com' ||
      host.endsWith('.example.com')
    )
  } catch {
    return false
  }
}

export function canUseLocalDevBypass(
  env: Pick<UcEnv, 'ENVIRONMENT'>,
  requestUrl?: string
): boolean {
  if (isProductionEnv(env)) {
    return false
  }
  if (requestUrl !== undefined) {
    return isLocalOrTestUrl(requestUrl)
  }
  return isExplicitNonProductionEnv(env)
}

export function resolvePublicOrigin(
  env: Pick<UcEnv, 'ENVIRONMENT' | 'UC_PUBLIC_ORIGIN'>,
  requestUrl: string
): string {
  const configured = env.UC_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '')
  if (isProductionEnv(env)) {
    const origin = configured || 'https://uc.uaauu.com'
    const parsed = new URL(origin)
    if (parsed.protocol !== 'https:') {
      throw new Error('UC_PUBLIC_ORIGIN must use https:// in production')
    }
    return parsed.origin
  }
  if (configured) {
    return new URL(configured).origin
  }
  return new URL(requestUrl).origin
}

export function getClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    '127.0.0.1'
  )
}
