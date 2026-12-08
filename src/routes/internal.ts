import { Hono } from 'hono'
import { z } from 'zod'
import type { UcBindings } from '../env'
import { verifyUcS2sRequest } from '../lib/s2s-auth'
import { GAME_ID_RE } from '../registry/games'
import { consumeAuthTicket } from '../services/ticket-service'

const consumeBodySchema = z.object({
  ticket: z.string().trim().min(16).max(128),
  gameId: z.string().trim().regex(GAME_ID_RE)
})

const MAX_BODY_BYTES = 4096

export function createInternalRoutes() {
  const app = new Hono<UcBindings>()

  app.post('/v1/internal/tickets/consume', async (c) => {
    c.header('Cache-Control', 'no-store, max-age=0')

    const contentLength = Number(c.req.header('content-length') ?? '0')
    if (contentLength > MAX_BODY_BYTES) {
      return c.json({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Request body too large' }, 413)
    }

    const rawBody = await c.req.text()
    if (rawBody.length > MAX_BODY_BYTES) {
      return c.json({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Request body too large' }, 413)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawBody)
    } catch {
      return c.json({ ok: false, code: 'INVALID_INPUT', error: 'Body must be valid JSON' }, 400)
    }

    const parsedBody = consumeBodySchema.safeParse(parsedJson)
    if (!parsedBody.success) {
      return c.json(
        { ok: false, code: 'INVALID_INPUT', error: 'Invalid ticket or gameId format' },
        400
      )
    }

    const s2s = await verifyUcS2sRequest({
      env: c.env,
      request: c.req.raw,
      rawBody,
      requestedGameId: parsedBody.data.gameId
    })
    if (!s2s.ok) {
      return c.json({ ok: false, code: s2s.code, error: s2s.error }, s2s.status)
    }

    const result = await consumeAuthTicket(c.env, parsedBody.data)
    if (!result.ok) {
      const status =
        result.code === 'TICKET_GAME_MISMATCH' ? 403 : result.code === 'INVALID_INPUT' ? 400 : 404
      return c.json(result, status)
    }

    return c.json(result, 200)
  })

  return app
}
