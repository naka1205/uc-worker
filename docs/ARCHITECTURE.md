# uc-worker 技术架构

版本：0.1 · 日期：2026-12-08 · 归属分期：**公共认证底座（第一期认证中枢 / 第二期统一通行证）**

> 严格遵循 Cloudflare Workers 生产最佳实践（最新 `compatibility_date`、全环境开启 Logs & Traces 可观测性、`wrangler types` 强类型生成、`WorkerEntrypoint<UcEnv>` 内网 RPC 零开销通信、Web Crypto 恒定时间验签、原生 `RateLimit` 绑定、零模块级可变请求状态与生产环境 Fail-Closed 反绕过守卫）。

本文说明 `uc-worker` 的**技术栈与 Cloudflare 绑定、运行时拓扑、目录结构、多渠道适配器与双通道验票协议、下游游戏 Worker 接入规范、`wrangler.jsonc` 蓝图及安全部署方案**；业务目标与边界见 [设计架构](DESIGN.md)，任务排期与状态见 [实施计划](PLAN.md)。

---

## 1. 技术栈与 Cloudflare 平台绑定

| 层                     | 选型 / 绑定名                                                             | 说明与最佳实践依据                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 边缘运行时             | Cloudflare Workers（`compatibility_date: "2026-12-08"`, `nodejs_compat`） | 保持最新兼容日期；基于标准 `fetch`、Web Crypto `crypto.subtle` 与 `WorkerEntrypoint` 构建                                                                                                                    |
| 路由框架               | Hono 4                                                                    | 纯后端轻量路由与中间件栈（无重型前端资源与 `ASSETS` 静态目录，保持极致精简）                                                                                                                                 |
| 边缘键值状态           | Workers KV（`UC_KV`）                                                     | 存储单次消费 OAuth `state`（TTL 300s）、一次性认证票据 `ticket`（TTL 60s）、S2S HTTP 防重放 `nonce`（TTL 300s）及限流降级计数                                                                                |
| 内网 RPC 入口          | `UcAuthRpc extends WorkerEntrypoint<UcEnv>`                               | 向同 Cloudflare 账号下的 `mir2worker`、`stone-age-worker` 等暴露类型安全、零公网延迟的 `consumeTicket` Service Binding RPC                                                                                   |
| 边缘原生限流           | Workers Rate Limiting（`AUTH_RATE_LIMITER`）                              | 边缘内存级拦截针对 `/oauth/:provider/start` 与 `/back/:provider` 的高频刷接口请求，配 `UC_KV` 容错回退                                                                                                       |
| 第二期通行证库（预留） | Cloudflare D1（`UC_DB`，第二期按需启用）                                  | 第一期不绑定数据库；第二期升级统一通行证时承载全局 `passport_accounts` 与 `passport_identities`                                                                                                              |
| 类型与运行时校验       | TypeScript 5.9（`strict`）+ `wrangler types` + Zod（`>= 4.5.0`）          | 绑定类型统一由 `wrangler types` 生成 `worker-configuration.d.ts`；使用 Zod 4.5+ 降低每个 Schema 堆内存占用                                                                                                   |
| 可观测性               | Workers Logs & Traces                                                     | `wrangler.jsonc` 顶层与 `env.production` **同时显式开启** `observability.enabled: true`、`observability.logs.enabled: true`、`observability.traces.enabled: true`，统一输出携带 `traceId` 的结构化 JSON 日志 |
| 本地仿真与测试         | Wrangler 4 + Vitest + `@cloudflare/vitest-pool-workers`                   | 在真实 `workerd` 运行时中测试多渠道握手、单次 `state`/`ticket` 销毁、跨游戏防串票、RPC 与 S2S 验签                                                                                                           |

---

## 2. 运行时拓扑

```mermaid
flowchart LR
  Player(["玩家浏览器"])

  subgraph GamePortals["各游戏独立门户 (*.178887.xyz)"]
    Mir2["mir2worker<br/>(mir2.178887.xyz)"]
    SA["stone-age-worker<br/>(sa.178887.xyz)"]
    NextGame["xx-worker<br/>(xx.178887.xyz)"]
  end

  subgraph UC["统一认证底座 (uc.uaauu.com)"]
    UCWorker["Cloudflare Edge<br/>uc-worker (Hono 4 + UcAuthRpc)"]
    Limiter["Workers RateLimit<br/>(AUTH_RATE_LIMITER)"]
    UCKV[("Workers KV<br/>(UC_KV: state 300s / ticket 60s)")]
    UCD1[("Cloudflare D1 (第二期预留)<br/>(UC_DB: 全局统一通行证)")]
  end

  subgraph Providers["第三方开放平台"]
    QQ["QQ 互联<br/>(graph.qq.com)"]
    WeChat["微信开放平台 (预留)<br/>(open.weixin.qq.com)"]
    GlobalIdP["Google / Steam / Apple<br/>(预留渠道适配器)"]
  end

  Player -->|"1. GET /auth/:provider/login<br/>(种游戏域 oauth_nonce Cookie)"| GamePortals
  Player -->|"2. 302 /oauth/:provider/start?game=...&nonce=..."| UCWorker
  Player <-->|"3. 第三方登录授权 & 回调<br/>https://uc.uaauu.com/back/:provider"| Providers
  UCWorker <-->|"4. 服务端换取 access_token & 资料"| Providers
  Player -->|"5. 302 跳回游戏回调 ?ticket=..."| GamePortals

  UCWorker <--> Limiter
  UCWorker <--> UCKV
  UCWorker -.->|"第二期启用"| UCD1

  Mir2 <-->|"6a. Service Binding RPC (首选)<br/>env.UC_AUTH.consumeTicket()"| UCWorker
  SA <-->|"6a. Service Binding RPC (首选)<br/>env.UC_AUTH.consumeTicket()"| UCWorker
  NextGame <-->|"6b. Service Binding 或 HMAC S2S HTTP"| UCWorker
```

---

## 3. 代码目录结构

```text
uc-worker/
  docs/
    DESIGN.md                   业务定位、职责边界与两阶段演进架构
    ARCHITECTURE.md             技术栈、协议契约、目录结构与安全规范（本文）
    PLAN.md                     任务排期、决策台账与模块文档索引
    modules/                    按模块开工细化的实现、联调与上线记录
  src/
    index.ts                    默认导出 ExportedHandler<UcEnv>（Hono HTTP 入口）及具名导出 UcAuthRpc
    rpc.ts                      UcAuthRpc extends WorkerEntrypoint<UcEnv>（Service Binding 内部验票入口）
    env.ts                      基于 worker-configuration.d.ts 的 UcEnv 类型组合与生产反绕过环境守卫
    registry/
      games.ts                  游戏白名单注册表解析、回调 URL 构造与生产环境根域名后缀硬校验
    providers/
      types.ts                  AuthProvider、NormalizedOAuthProfile 与 OAuthProviderAdapter 标准接口
      index.ts                  渠道注册中心（按 provider 名称分发适配器与启用状态检查）
      qq.ts                     QQ 互联适配器（authorize -> token?fmt=json -> me?unionid=1 -> get_user_info）
      wechat.ts                 （预留槽位）微信开放平台网站应用扫码适配器
      google.ts                 （预留槽位）Google OIDC 适配器
      steam.ts                  （预留槽位）Steam OpenID 2.0 适配器
      apple.ts                  （预留槽位）Sign in with Apple (form_post) 适配器
    services/
      state-service.ts          UC_KV oauth:state:<id>（TTL 300s）签发与单次原子消费销毁
      ticket-service.ts         UC_KV oauth:ticket:<id>（TTL 60s）签发与绑定 gameId 核销核心服务（RPC 与 HTTP 共用）
    lib/
      crypto.ts                 Web Crypto 随机 hex 生成、SHA-256、HMAC-SHA256 与恒定时间比对
      s2s-auth.ts               跨账号/异构后端兜底验票的 HMAC-SHA256 + Timestamp + Nonce 鉴权与 gameId 作用域校验
      rate-limit.ts             AUTH_RATE_LIMITER 原生绑定优先 + UC_KV 滑窗容错降级限流器
      logger.ts                 结构化 JSON 日志辅助器（强制包含 traceId、event、gameId、provider）
    routes/
      system.ts                 GET /health、GET /、GET /robots.txt（纯净无游戏业务内容、禁止爬虫索引）
      oauth.ts                  GET /oauth/:provider/start、GET /oauth/:provider/mock-authorize、GET|POST /back/:provider
      internal.ts               POST /v1/internal/tickets/consume（HMAC-SHA256 S2S 兜底验票路由）
  wrangler.jsonc                Bindings、observability (logs + traces) 及 default / production 双环境隔离配置
  worker-configuration.d.ts     由 wrangler types 自动生成（严禁手改）
  .dev.vars.example             本地开发 Secrets 模板（严禁提交真实密钥）
  tests/                        @cloudflare/vitest-pool-workers 全链路契约与安全边界测试
```

---

## 4. 核心协议与接口契约

### 4.1 游戏白名单注册表与生产域名硬防线（`GAME_REGISTRY`）

`uc-worker` **严禁从请求查询参数接收任意回跳 URL**，所有合法下游游戏必须在 `GAME_REGISTRY` 中显式注册：

```ts
export interface RegisteredGame {
  gameId: string // 2~24 位小写字母、数字或连字符，如 'mir2' | 'sa'
  callbackTemplate: string // 如 'https://mir2.178887.xyz/auth/{provider}/callback'
  s2sKeyId?: string // 可选：使用 S2S HTTP 兜底验票时绑定的专属 KeyId（防止跨游戏冒用凭证）
}
```

- **配置方式**：内置默认注册表（覆盖 `mir2`、`sa`），并支持通过 `vars.GAME_REGISTRY_JSON` 覆盖（便于本地开发映射到 `http://127.0.0.1:8787` / `8788`）。
- **生产环境 Fail-Closed 域名守卫**：当 `ENVIRONMENT === "production"` 时，`resolveGameCallbackUrl()` 强制校验：
  1. 协议必须为 `https:`（拒绝 `http:`）；
  2. 主机名必须命中 `vars.ALLOWED_CALLBACK_ROOT_DOMAINS`（默认 `"178887.xyz"`，即仅放行 `*.178887.xyz`，拒绝 `localhost`、裸 IP 或任何未授权外部域名）；
  3. `{provider}` 占位符仅允许替换为受控枚举标识符（如 `qq` → `https://mir2.178887.xyz/auth/qq/callback`，与现有 `mir2worker` 和 `stone-age-worker` 路由完全对齐）。

### 4.2 多渠道适配器契约与归一化身份模型

所有第三方登录渠道统一实现 `OAuthProviderAdapter`，向上层屏蔽协议差异（OAuth 2.0 `GET` 回调、OpenID 2.0 参数校验或 Apple `POST form_post` 回调）：

```ts
export type AuthProvider = 'qq' | 'wechat' | 'google' | 'steam' | 'apple'

export interface NormalizedOAuthProfile {
  provider: AuthProvider
  openid: string // 渠道下用户唯一标识（QQ/微信 openid、Google sub、SteamID64、Apple sub）
  unionid: string | null // 同一开放平台主体跨应用统一标识（QQ unionid=1 / 微信 unionid，无则为 null）
  nickname: string // 清洗后的显示昵称（截断控制字符，兜底如 'QQ玩家'）
  avatarUrl: string | null
  email: string | null
}

export interface OAuthProviderAdapter {
  readonly provider: AuthProvider
  isConfigured(env: UcEnv): boolean
  buildAuthorizeUrl(ctx: {
    env: UcEnv
    requestUrl: string
    redirectUri: string // 固定形如 `${UC_PUBLIC_ORIGIN}/back/${provider}`（QQ 为 https://uc.uaauu.com/back/qq）
    state: string
  }): string
  exchangeCallbackForProfile(ctx: {
    env: UcEnv
    requestUrl: string
    redirectUri: string
    params: URLSearchParams
  }): Promise<NormalizedOAuthProfile>
}
```

**首期 QQ 互联适配器（`src/providers/qq.ts`）关键细节**：

- 生产环境 `redirectUri` 固定由 `UC_PUBLIC_ORIGIN`（`https://uc.uaauu.com`）拼出 **`https://uc.uaauu.com/back/qq`**，在 `authorize` 与 `token` 两步严格保持字节级一致。
- 依次请求：
  1. `https://graph.qq.com/oauth2.0/token?grant_type=authorization_code&...&fmt=json`（8s 超时）
  2. `https://graph.qq.com/oauth2.0/me?access_token=...&unionid=1&fmt=json`（8s 超时，同时提取 `openid` 与 `unionid`）
  3. `https://graph.qq.com/user/get_user_info`（5s 超时，非致命降级：拉取昵称与头像超时不阻塞主登录流程）

### 4.3 公开 HTTP 路由规范（`https://uc.uaauu.com`）

所有公开响应均统一附加 `X-Robots-Tag: noindex, nofollow`、`X-Content-Type-Options: nosniff`、`Strict-Transport-Security` 与 `X-UC-Trace-Id`：

| 方法与路径                            | 用途                                       | 关键输入校验与响应行为                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                         | 存活探针                                   | 返回 `200` `{ "ok": true, "service": "uc-worker" }`                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /`                               | 根路径占位                                 | 返回 `200` 纯文本/极简 JSON 服务状态，**不展示任何游戏名称、列表或门户入口**                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /robots.txt`                     | 爬虫屏蔽                                   | 返回 `User-agent: *\nDisallow: /\n`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /oauth/:provider/start`          | 游戏站发起授权跳转                         | 校验 `provider` 已启用、`game` 在白名单中、`nonce` 符合 `/^[A-Za-z0-9_-]{16,128}$/`；经过 `AUTH_RATE_LIMITER` 限流；生成 40 位十六进制 `state` 存入 `UC_KV`（`oauth:state:${state}`，TTL `300s`），返回 `302` 至渠道授权页（`Cache-Control: no-store`）                                                                                                                                                                                                    |
| `GET /oauth/:provider/mock-authorize` | 本地无密钥联调页                           | **仅当非生产环境 + 本地/测试 Host + `OAUTH_MOCK=true` 且未配真实密钥时生效**（生产环境一律返回 `404`）；提供模拟确认按钮跳往 `/back/:provider?code=mock_...&state=...`                                                                                                                                                                                                                                                                                     |
| `GET\|POST /back/:provider`           | 第三方平台授权回调（QQ 为 `GET /back/qq`） | 从 query（`GET`）或 form body（`POST`）提取 `state` 与回调参数；**立即读取并删除 `oauth:state:${state}`**（缺失/过期直接返回 `400 CSRF_STATE_INVALID`，绝不重定向）；若用户取消或上游报错则 `302` 回对应游戏回调 `?error=...&nonce=<nonce>`；换取身份成功后写入 `oauth:ticket:${ticket}`（TTL `60s`），携带 `Referrer-Policy: no-referrer` 与 `Cache-Control: no-store` 返回 `302` 至 `https://<game>.178887.xyz/auth/<provider>/callback?ticket=<ticket>` |

### 4.4 票据核销双通道契约（Service Binding RPC 优先 + HMAC S2S 兜底）

两条通道共用 `src/services/ticket-service.ts` 中的 `consumeAuthTicket()`，确保安全语义完全一致：

#### 票据核心核销规则

1. 校验 `ticket` 格式符合 `/^[0-9a-f]{48}$/`，`gameId` 非空。
2. 从 `UC_KV` 读取 `oauth:ticket:${ticket}`；若不存在则立即返回 `{ ok: false, code: 'TICKET_INVALID_OR_EXPIRED' }`。
3. **无论后续比对是否通过，读取后立即执行 `UC_KV.delete(key)`**（防止任何试探或重放）。
4. 核对票据内记录的 `entry.gameId === expectedGameId`：若不一致，记录 `warn` 安全审计日志并返回 `{ ok: false, code: 'TICKET_GAME_MISMATCH' }`（阻断跨游戏串票攻击）。
5. 返回成功载荷：
   ```ts
   export interface ConsumedTicketPayload {
     gameId: string
     nonce: string // 原样带回游戏发起授权时的浏览器绑定 nonce
     passportUid: string | null // 第一期固定为 null；第二期挂载 D1 后填充全局通行证 ID
     profile: NormalizedOAuthProfile // { provider, openid, unionid, nickname, avatarUrl, email }
     issuedAt: number
   }

   export type ConsumeTicketResult =
     | { ok: true; data: ConsumedTicketPayload }
     | {
         ok: false
         code: 'INVALID_INPUT' | 'TICKET_INVALID_OR_EXPIRED' | 'TICKET_GAME_MISMATCH'
         error: string
       }
   ```

#### 通道 A（首选）：Cloudflare Service Binding RPC（`UcAuthRpc`）

- `src/rpc.ts` 正确继承 `WorkerEntrypoint<UcEnv>`（从 `'cloudflare:workers'` 导入，内部统一通过 `this.env.UC_KV` 访问绑定）：
  ```ts
  import { WorkerEntrypoint } from 'cloudflare:workers'
  import type { UcEnv } from './env'
  import { consumeAuthTicket, type ConsumeTicketResult } from './services/ticket-service'

  export class UcAuthRpc extends WorkerEntrypoint<UcEnv> {
    async consumeTicket(input: { ticket: string; gameId: string }): Promise<ConsumeTicketResult> {
      return consumeAuthTicket(this.env, input)
    }
  }
  ```

#### 通道 B（跨账号 / 异构后端 / 单仓独立本地联调兜底）：`POST /v1/internal/tickets/consume`

- 请求体：`{ "ticket": "<48位hex>", "gameId": "mir2" }`
- 请求头鉴权（对齐 `mir2worker` / `stone-age-worker` 既有 Web Crypto HMAC-SHA256 S2S 规范）：
  - `X-UC-Key-Id`：调用方凭证标识（在 `UC_S2S_KEYS_JSON` Secret 中绑定允许访问的 `gameId`，例如 `mir2_portal` 仅允许核销 `gameId === "mir2"` 的票据）
  - `X-UC-Timestamp`：Unix 秒级时间戳（允许 `±300s` 时钟偏移）
  - `X-UC-Nonce`：16 字节随机 hex（写入 `UC_KV` `s2s:nonce:<keyId>:<nonce>` TTL `300s` 防重放）
  - `X-UC-Signature`：`HMAC-SHA256(secret, "POST\n/v1/internal/tickets/consume\n\n" + timestamp + "\n" + nonce + "\n" + sha256Hex(body))`，使用恒定时间比对校验。

### 4.5 跨主域多游戏登录全链路时序（以 `mir2.178887.xyz` 为例）

```mermaid
sequenceDiagram
  participant B as 玩家浏览器
  participant G as mir2worker (mir2.178887.xyz)
  participant UC as uc-worker (uc.uaauu.com)
  participant KV as UC_KV
  participant QQ as graph.qq.com
  participant API as mir2api (/v1/s2s/*)

  B->>G: GET /auth/qq/login
  G->>G: 生成随机 nonce
  G-->>B: Set-Cookie: oauth_nonce=<nonce> (HttpOnly; Secure; SameSite=Lax; Max-Age=300)<br/>302 -> https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=<nonce>

  B->>UC: GET /oauth/qq/start?game=mir2&nonce=<nonce>
  UC->>UC: 校验 game="mir2" 命中白名单 & AUTH_RATE_LIMITER 限流
  UC->>KV: PUT oauth:state:<state> = { provider:"qq", gameId:"mir2", nonce } (TTL 300s)
  UC-->>B: 302 -> https://graph.qq.com/oauth2.0/authorize?redirect_uri=https://uc.uaauu.com/back/qq&state=<state>

  B->>QQ: 扫码 / 确认授权
  QQ-->>B: 302 -> https://uc.uaauu.com/back/qq?code=<code>&state=<state>

  B->>UC: GET /back/qq?code=<code>&state=<state>
  UC->>KV: GET & DELETE oauth:state:<state>（单次消费防重放）
  UC->>QQ: token(fmt=json) -> me(unionid=1) -> get_user_info
  UC->>KV: PUT oauth:ticket:<ticket> = { gameId:"mir2", nonce, passportUid:null, profile } (TTL 60s)
  UC-->>B: Referrer-Policy: no-referrer / Cache-Control: no-store<br/>302 -> https://mir2.178887.xyz/auth/qq/callback?ticket=<ticket>

  B->>G: GET /auth/qq/callback?ticket=<ticket> (自动携带 Cookie: oauth_nonce=<nonce>)
  G->>UC: Service Binding RPC: env.UC_AUTH.consumeTicket({ ticket, gameId: "mir2" })
  UC->>KV: GET & DELETE oauth:ticket:<ticket> & 校验 gameId === "mir2"
  UC-->>G: { ok: true, data: { gameId: "mir2", nonce, passportUid: null, profile } }
  G->>G: 恒定时间比对 data.nonce === Cookie.oauth_nonce 并清除 oauth_nonce Cookie
  G->>API: POST /v1/s2s/oauth/qq/resolve (profile)
  alt 已绑定传奇账号
    API-->>G: { bound: true, account }
    G-->>B: Set-Cookie: mir2_session=... -> 302 /account
  else 首次授权未绑定
    API-->>G: { bound: false }
    G-->>B: 存入 MIR2_KV pendingToken -> 渲染 /auth/qq/complete 新建或绑定账号
  end
```

### 4.6 下游游戏门户 Worker（`mir2worker` / `stone-age-worker`）接入规范

任何新接入 `uc-worker` 的游戏官网 Worker（`xx.178887.xyz`）仅需遵循以下三步标准改造，无需配置任何第三方开放平台密钥：

1. **`wrangler.jsonc` 挂载 Service Binding 与 `UC_BASE_URL`**：
   ```jsonc
   "services": [
     { "binding": "UC_AUTH", "service": "uc-worker", "entrypoint": "UcAuthRpc" }
   ],
   "vars": {
     "UC_BASE_URL": "https://uc.uaauu.com",
     "UC_GAME_ID": "mir2"
   }
   ```
2. **发起登录 `/auth/:provider/login`**：生成 20 字节随机 hex `nonce`，下发 `oauth_nonce` Cookie（`HttpOnly; SameSite=Lax; Path=/auth; Max-Age=300`，HTTPS 下加 `Secure`），`302` 重定向至 `${env.UC_BASE_URL}/oauth/${provider}/start?game=${env.UC_GAME_ID}&nonce=${nonce}`。
3. **处理回调 `/auth/:provider/callback`**：
   - 若含 `?error=...`，清理 `oauth_nonce` Cookie 后友好重定向回登录弹窗提示；
   - 若含 `?ticket=...`，读取并清除 `oauth_nonce` Cookie，调用 `await c.env.UC_AUTH.consumeTicket({ ticket, gameId: c.env.UC_GAME_ID })`，校验 `res.ok && timingSafeEqual(res.data.nonce, cookieNonce)` 后衔接各自游戏的 `resolve / register-and-bind / bind` 闭环。

---

## 5. Cloudflare Workers 安全红线与 `wrangler.jsonc` 蓝图

### 5.1 平台运行时反模式防线

1. **严格区分绑定访问方式**：在 Hono `fetch` 路由中通过 `c.env.X` 访问绑定；在 `UcAuthRpc extends WorkerEntrypoint<UcEnv>` 子类中必须通过 `this.env.X` 与 `this.ctx.waitUntil(...)` 访问，禁止混用或解构 `ctx`（`const { waitUntil } = ctx` 会丢失接收者报错）。
2. **零模块级可变请求状态**：不在模块作用域缓存任何用户请求、`state` 或密钥解析后的可变会话数据，防止跨请求数据串扰。
3. **票据防泄露响应头**：`/back/:provider` 发出的所有携带 `?ticket=` 的 `302` 响应必须显式设置 `Referrer-Policy: no-referrer` 与 `Cache-Control: no-store, max-age=0`，防止下游页面加载第三方外链图片/脚本时通过 `Referer` 泄露 URL（即便票据已一次性消费）。
4. **生产环境反绕过自检（Fail-Closed）**：当 `ENVIRONMENT === "production"` 时，无论 `OAUTH_MOCK` 配置为何值，`isMockMode()` 恒返回 `false`，未配置真实渠道密钥时直接返回 `503 OAUTH_PROVIDER_NOT_CONFIGURED`。

### 5.2 `wrangler.jsonc` 配置蓝图

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "uc-worker",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-08",
  "compatibility_flags": ["nodejs_compat"],
  "observability": {
    "enabled": true,
    "logs": {
      "enabled": true,
      "head_sampling_rate": 1
    },
    "traces": {
      "enabled": true,
      "head_sampling_rate": 0.2
    }
  },
  "kv_namespaces": [
    {
      "binding": "UC_KV",
      "id": "00000000000000000000000000000000"
    }
  ],
  "ratelimits": [
    {
      "name": "AUTH_RATE_LIMITER",
      "namespace_id": "2001",
      "simple": {
        "limit": 30,
        "period": 60
      }
    }
  ],
  "vars": {
    "ENVIRONMENT": "development",
    "UC_PUBLIC_ORIGIN": "http://127.0.0.1:8790",
    "ALLOWED_CALLBACK_ROOT_DOMAINS": "178887.xyz",
    "OAUTH_MOCK": "true",
    "GAME_REGISTRY_JSON": "{\"mir2\":{\"callbackTemplate\":\"http://127.0.0.1:8787/auth/{provider}/callback\"},\"sa\":{\"callbackTemplate\":\"http://127.0.0.1:8788/auth/{provider}/callback\"}}"
  },
  "env": {
    "production": {
      "name": "uc-worker",
      "observability": {
        "enabled": true,
        "logs": {
          "enabled": true,
          "head_sampling_rate": 1
        },
        "traces": {
          "enabled": true,
          "head_sampling_rate": 0.2
        }
      },
      "kv_namespaces": [
        {
          "binding": "UC_KV",
          "id": "<PRODUCTION_UC_KV_NAMESPACE_ID>"
        }
      ],
      "ratelimits": [
        {
          "name": "AUTH_RATE_LIMITER",
          "namespace_id": "2001",
          "simple": {
            "limit": 20,
            "period": 60
          }
        }
      ],
      "vars": {
        "ENVIRONMENT": "production",
        "UC_PUBLIC_ORIGIN": "https://uc.uaauu.com",
        "ALLOWED_CALLBACK_ROOT_DOMAINS": "178887.xyz",
        "OAUTH_MOCK": "false",
        "GAME_REGISTRY_JSON": "{\"mir2\":{\"callbackTemplate\":\"https://mir2.178887.xyz/auth/{provider}/callback\"},\"sa\":{\"callbackTemplate\":\"https://sa.178887.xyz/auth/{provider}/callback\"}}"
      }
    }
  }
}
```

---

## 6. Secrets 管理、本地多 Worker 联调与部署

### 6.1 生产 Secrets 清单（仅通过 `wrangler secret put --env production` 注入）

- **首期必配**：
  - `QQ_APP_ID`：腾讯开放平台 / QQ 互联应用 AppID（绑定 `https://uc.uaauu.com/back/qq`）
  - `QQ_APP_KEY`：腾讯开放平台 / QQ 互联应用 AppKey
- **按需选配**：
  - `UC_S2S_KEYS_JSON`：当启用 HTTP S2S 兜底验票通道时注入，格式如 `{"mir2_portal":{"secret":"<32字节随机hex>","gameId":"mir2"}}`
  - 后续扩展渠道密钥：`WECHAT_APP_ID` / `WECHAT_APP_SECRET`、`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`、`APPLE_CLIENT_ID` / `APPLE_KEY_SECRET` 等

### 6.2 本地多 Worker Service Binding 联合调试与常用命令

Wrangler 4 原生支持在同一本地 `workerd` 进程内同时挂载 `uc-worker` 与下游游戏 Worker（如 `mir2worker`），零网络配置即可本地实测 `Service Binding RPC` + `Mock QQ OAuth` 完整跨域闭环：

```bash
# 单仓开发与校验
npm run dev          # wrangler dev --port 8790 本地运行 uc-worker
npm run types        # wrangler types 同步生成 worker-configuration.d.ts
npm run typecheck    # tsc --noEmit 严格类型检查
npm run lint         # eslint .
npm test             # vitest (@cloudflare/vitest-pool-workers 契约测试)

# 与 mir2worker 本地双 Worker Service Binding 联合联调（在 mir2worker 目录执行）：
npx wrangler dev -c wrangler.jsonc -c ../uc-worker/wrangler.jsonc

# 生产发布（绑定自定义域 uc.uaauu.com）
npx wrangler deploy --dry-run --env production
npx wrangler deploy --env production
```
