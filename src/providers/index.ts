import {
  appleProviderAdapter,
  googleProviderAdapter,
  steamProviderAdapter,
  wechatProviderAdapter
} from './placeholders'
import { qqProviderAdapter } from './qq'
import { isAuthProvider, type AuthProvider, type OAuthProviderAdapter } from './types'

const ADAPTERS: Record<AuthProvider, OAuthProviderAdapter> = {
  qq: qqProviderAdapter,
  wechat: wechatProviderAdapter,
  google: googleProviderAdapter,
  steam: steamProviderAdapter,
  apple: appleProviderAdapter
}

export function getProviderAdapter(provider: string | undefined): OAuthProviderAdapter | null {
  if (!provider) {
    return null
  }
  const normalized = provider.trim().toLowerCase()
  if (!isAuthProvider(normalized)) {
    return null
  }
  return ADAPTERS[normalized]
}
