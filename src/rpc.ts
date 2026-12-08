import { WorkerEntrypoint } from 'cloudflare:workers'
import type { UcEnv } from './env'
import {
  consumeAuthTicket,
  type ConsumeTicketInput,
  type ConsumeTicketResult
} from './services/ticket-service'

export class UcAuthRpc extends WorkerEntrypoint<UcEnv> {
  async consumeTicket(input: ConsumeTicketInput): Promise<ConsumeTicketResult> {
    return consumeAuthTicket(this.env, input)
  }
}
