import { Hono } from 'hono'
import type { UcBindings } from '../env'

export function createSystemRoutes() {
  const app = new Hono<UcBindings>()

  app.get('/health', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true, service: 'uc-worker' })
  })

  // Headless technical status endpoint — intentionally holds zero game marketing/download content
  app.get('/', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true, service: 'uc-worker', mode: 'headless-auth-broker' })
  })

  // Prevent search engine indexing of the ICP-filed callback domain
  app.get('/robots.txt', (c) => {
    c.header('Cache-Control', 'public, max-age=86400')
    return c.text('User-agent: *\nDisallow: /\n')
  })

  return app
}
