import { Hono } from 'hono'
import type { UcBindings, UcEnv } from './env'
import { logJson } from './lib/logger'
import { createInternalRoutes } from './routes/internal'
import { createOAuthRoutes } from './routes/oauth'
import { createSystemRoutes } from './routes/system'

export { UcAuthRpc } from './rpc'
export type { AuthProvider, NormalizedOAuthProfile } from './providers/types'
export type {
  ConsumeTicketInput,
  ConsumeTicketResult,
  ConsumedTicketPayload
} from './services/ticket-service'

export function createUcWorkerApp() {
  const app = new Hono<UcBindings>()

  app.use('*', async (c, next) => {
    const traceId = crypto.randomUUID()
    const started = Date.now()
    c.set('traceId', traceId)

    await next()

    c.header('X-UC-Trace-Id', traceId)
    c.header('X-Robots-Tag', 'noindex, nofollow')
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    c.header('X-Content-Type-Options', 'nosniff')
    if (!c.res.headers.has('Referrer-Policy')) {
      c.header('Referrer-Policy', 'no-referrer')
    }
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )

    logJson('info', 'http request', {
      traceId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      durationMs: Date.now() - started
    })
  })

  app.route('/', createSystemRoutes())
  app.route('/', createOAuthRoutes())
  app.route('/', createInternalRoutes())

  app.notFound((c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: false, code: 'NOT_FOUND', error: 'Resource not found' }, 404)
  })

  app.onError((err, c) => {
    const traceId = c.get('traceId') ?? ''
    logJson('error', 'unhandled uc-worker error', {
      traceId,
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err)
    })
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: false, code: 'INTERNAL', error: 'Internal server error', traceId }, 500)
  })

  return app
}

const app = createUcWorkerApp()

export default {
  fetch(request: Request, env: UcEnv, ctx: ExecutionContext): Promise<Response> | Response {
    return app.fetch(request, env, ctx)
  }
} satisfies ExportedHandler<UcEnv>
