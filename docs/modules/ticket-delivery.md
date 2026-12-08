# 一次性票据与双通道核销

对应任务：U3-01、U3-02、U3-03

## 范围

实现 `UC_KV` 60 秒高熵不透明票据（`ticket`）的签发与单次销毁核心服务、同 Cloudflare 账号零延迟内网核销的 `UcAuthRpc`（`WorkerEntrypoint<UcEnv>` Service Binding RPC）、跨账号/异构后端兜底核销的 `POST /v1/internal/tickets/consume`（Web Crypto HMAC-SHA256 + Timestamp + Nonce + `KeyId -> gameId` 作用域绑定），以及 `workerd` 运行时契约测试与 CI 流水线。

## 设计细化

- **零明文隐私回跳与防 Referer 泄露**：回跳 URL 仅携带 48 位随机十六进制 `ticket`，不在 URL 中暴露 `openid`、`unionid` 或昵称；`/back/:provider` 强制下发 `Referrer-Policy: no-referrer` 与 `Cache-Control: no-store, max-age=0`。
- **首读即焚与防跨游戏串票**：`consumeAuthTicket()` 在首次从 `UC_KV` 读出 `oauth:ticket:<ticket>` 后**立即执行 `delete`**，随后再校验 `entry.gameId === input.gameId`。若 A 游戏尝试冒领签发给 B 游戏的 `ticket`，不仅返回 `TICKET_GAME_MISMATCH`，且原票据已被同步作废，杜绝二次试探。
- **双通道统一内核**：
  1. `UcAuthRpc extends WorkerEntrypoint<UcEnv>`：遵循 Workers 平台规范通过 `this.env.UC_KV` 访问存储，供同账号下的 `mir2worker`、`stone-age-worker` 零网络开销直接调用。
  2. `POST /v1/internal/tickets/consume`：校验 `X-UC-Key-Id`、`X-UC-Timestamp`（`±300s`）、`X-UC-Nonce`（`UC_KV` 防重放）与 `X-UC-Signature`（恒定时间 HMAC-SHA256），并强制要求该 `KeyId` 绑定的 `gameId` 与请求体 `gameId` 一致。
- **第二期无缝预留**：返回载荷 `ConsumedTicketPayload` 固定包含 `passportUid: string | null`（第一期为 `null`），未来挂载 Cloudflare D1 升级统一通行证时无需破坏现有游戏门户契约。

## 接口

- Service Binding RPC：`UcAuthRpc.consumeTicket({ ticket, gameId }) -> Promise<ConsumeTicketResult>`
- S2S HTTP：`POST /v1/internal/tickets/consume`（携带 `X-UC-Key-Id` / `X-UC-Timestamp` / `X-UC-Nonce` / `X-UC-Signature`）

## 实现记录

- `src/services/ticket-service.ts`
- `src/rpc.ts`、`src/routes/internal.ts`、`src/index.ts`
- `tests/uc-worker.test.ts`、`.github/workflows/ci.yml`

## 验证

- `npm run types`、`npm run typecheck`、`npm run lint`、`npm test`（`@cloudflare/vitest-plugin` `workerd` 运行时全量通过）。

## 遗留问题

- 无。
