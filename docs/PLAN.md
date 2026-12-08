# uc-worker 实施计划

建立：2026-12-08 · 状态最后更新：2026-12-08 · 归属分期：**公共认证底座（第一期认证中枢 / 第二期统一通行证）**

本文是 `uc-worker` 的任务排期与状态台账。业务定位、合规隔离边界与演进路线见 [设计架构](DESIGN.md)，Cloudflare 绑定、多渠道适配器与双通道验票协议见 [技术架构](ARCHITECTURE.md)。

---

## 1. 文档与 Cloudflare 工程规则

1. **三份基线文档**：`DESIGN.md`、`ARCHITECTURE.md` 与本文（`PLAN.md`），日常迭代不改写基线正文，仅更新本文状态与 `docs/modules/<模块>.md`。
2. **模块文档固定结构**：
   ```markdown
   # <模块名>

   对应任务：<编号>

   ## 范围

   ## 设计细化

   ## 接口

   ## 实现记录

   ## 验证

   ## 遗留问题
   ```
3. **Workers 质量与安全红线**：
   - 每次变更 `wrangler.jsonc` 绑定后必须执行 `npm run types`（`wrangler types`）同步 `worker-configuration.d.ts`，严禁手写漂移 `Env` 或使用 `any`；
   - 默认环境与 `env.production` 均须显式开启 `observability.enabled`、`observability.logs.enabled` 与 `observability.traces.enabled`；
   - `UcAuthRpc` 必须继承 `WorkerEntrypoint<UcEnv>` 并通过 `this.env.UC_KV` 访问绑定；
   - 生产环境强制校验游戏回调地址为 `https://` 且命中 `ALLOWED_CALLBACK_ROOT_DOMAINS`（如 `*.178887.xyz`），并物理关闭 `OAUTH_MOCK`。

**状态取值**：`未开始` · `进行中` · `已完成` · `阻塞` · `已取消`

---

## 2. 模块文档索引

| 模块                         | 文档                            | 覆盖内容                                                                                                                                                                                                      | 是否已创建 |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 工程底座与游戏白名单防线     | `modules/foundation.md`         | Workers + Hono 4 工程、`wrangler.jsonc`、`GAME_REGISTRY` 与生产根域名后缀硬校验、原生 `RateLimit` + KV 回退、Web Crypto 工具、纯净 `/health` 与 `/robots.txt`                                                 | 是         |
| 多渠道适配器与 QQ 互联握手   | `modules/oauth-providers.md`    | `OAuthProviderAdapter` 标准契约、`UC_KV` 单次 `state`（300s）签发消费、`/oauth/:provider/start` 与 `GET\|POST /back/:provider`（首发 `/back/qq`）、本地 Fail-Closed Mock 页及微信/Google/Steam/Apple 扩展槽位 | 是         |
| 一次性票据与双通道核销       | `modules/ticket-delivery.md`    | 60s 不透明 `ticket` 签发、`UcAuthRpc.consumeTicket`（Service Binding RPC）、`POST /v1/internal/tickets/consume`（HMAC-SHA256 S2S 兜底）、防跨游戏串票与 workerd 契约测试                                      | 是         |
| 线上部署与多游戏门户接入     | `modules/deploy-integration.md` | `uc.uaauu.com` 生产 KV/Secrets/自定义域发布、`mir2worker`（`mir2.178887.xyz`）与 `stone-age-worker`（`sa.178887.xyz`）对接改造及全链路验收清单                                                                | 是         |
| 平台统一通行证（第二期预留） | `modules/passport-d1.md`        | 挂载 Cloudflare D1（`UC_DB`）、全局 `passportUid` 账号映射与多自研新游一账通玩升级                                                                                                                            | 否         |

---

## 3. 待定与确认事项

来自 [设计架构](DESIGN.md) §5。

| 编号 | 事项                                                                                                                    | 影响任务     | 状态   | 更新  |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | ------------ | ------ | ----- |
| D1   | 定位为纯后端无门户页面的多渠道统一认证中心，部署于 `https://uc.uaauu.com`，QQ 回调固定为 `https://uc.uaauu.com/back/qq` | 全体第一期   | 已确认 | 12-08 |
| D2   | 第一期采用轻状态认证中枢（仅 `UC_KV`），票据载荷预留 `passportUid: string \| null` 兼容第二期 D1 统一通行证             | U3-01、U5-01 | 已确认 | 12-08 |
| D3   | 同时支持 Service Binding RPC（同账号首选）与 HMAC-SHA256 S2S HTTP（跨账号/本地单仓联调兜底）双通道核销票据              | U3-01、U3-02 | 已确认 | 12-08 |
| D4   | 确认 `uaauu.com` 与 `178887.xyz` 是否位于同一 Cloudflare 账号，决定生产环境启用 RPC 绑定还是 S2S HTTP 密钥              | U4-01、U4-02 | 已确认 | 12-08 |
| D5   | 确认除首期 QQ 互联（`qq`）外下一批优先接入的第三方渠道（如微信 `wechat`、Google、Steam）                                | U2-03        | 待确认 | 12-08 |

---

## 4. 任务排期

编号一经分配不复用。下游跨仓协同改造以 `mir2worker` / `stone-age-worker` 标示。

### 准备

| 编号 | 任务                                                                           | 状态   | 更新  |
| ---- | ------------------------------------------------------------------------------ | ------ | ----- |
| U-01 | 输出 `docs/DESIGN.md`、`docs/ARCHITECTURE.md`、`docs/PLAN.md` 三份基线设计文档 | 已完成 | 12-08 |

### 阶段 1：Workers 工程底座、游戏白名单注册表与安全防线（第一期）

| 编号  | 任务                                                                                                                                               | 模块文档   | 依赖  | 状态   | 更新  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----- | ------ | ----- |
| U1-01 | 初始化 Cloudflare Workers + Hono 4 + `wrangler.jsonc`（双环境开启 Logs & Traces）+ `wrangler types` + `@cloudflare/vitest-pool-workers`            | foundation | D1    | 已完成 | 12-08 |
| U1-02 | 实现 Web Crypto 安全工具、结构化 JSON 日志、`AUTH_RATE_LIMITER` + `UC_KV` 限流器、纯净系统路由（`/health`、`/`、`/robots.txt` + `noindex` 响应头） | foundation | U1-01 | 已完成 | 12-08 |
| U1-03 | 实现 `GAME_REGISTRY` 多游戏白名单解析器与生产环境 Fail-Closed 根域名后缀校验守卫（防 Open Redirect）                                               | foundation | U1-01 | 已完成 | 12-08 |

### 阶段 2：多渠道适配器体系与 QQ 互联（`/back/qq`）握手闭环（第一期）

| 编号  | 任务                                                                                                                                                                                             | 模块文档        | 依赖         | 状态   | 更新  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ------------ | ------ | ----- |
| U2-01 | 定义 `OAuthProviderAdapter` / `NormalizedOAuthProfile` 标准接口，实现 `UC_KV` 单次 `state`（300s）服务及 `/oauth/:provider/start`、`GET\|POST /back/:provider` 统一路由骨架                      | oauth-providers | U1-02、U1-03 | 已完成 | 12-08 |
| U2-02 | 实现 QQ 互联适配器（锁定 `https://uc.uaauu.com/back/qq`，`authorize` -> `token?fmt=json` -> `me?unionid=1` -> `get_user_info`）与非生产环境 Fail-Closed `/oauth/:provider/mock-authorize` 仿真页 | oauth-providers | U2-01        | 已完成 | 12-08 |
| U2-03 | 预置微信（`wechat`）、Google、Steam、Apple 适配器注册桩与启用配置自检（后续按 D5 优先级逐个激活）                                                                                                | oauth-providers | U2-01、D5    | 已完成 | 12-08 |

### 阶段 3：60s 一次性票据签发、RPC / S2S 双通道核销与契约测试（第一期）

| 编号  | 任务                                                                                                                                                                                               | 模块文档        | 依赖          | 状态   | 更新  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------- | ------ | ----- |
| U3-01 | 实现 `UC_KV` 60 秒一次性 `ticket` 签发与绑定 `gameId` 单次销毁核心服务，并导出 `UcAuthRpc extends WorkerEntrypoint<UcEnv>`                                                                         | ticket-delivery | U2-02、D2、D3 | 已完成 | 12-08 |
| U3-02 | 实现 `POST /v1/internal/tickets/consume` HMAC-SHA256 + Timestamp + Nonce S2S 验票接口（绑定 `KeyId -> gameId` 作用域防越权）                                                                       | ticket-delivery | U3-01、D3     | 已完成 | 12-08 |
| U3-03 | 补齐 `workerd` 运行时全链路测试（QQ 握手与 Mock、单次 `state`/`ticket` 重放拦截、跨游戏冒领 `TICKET_GAME_MISMATCH`、生产环境反绕过与非白名单域名阻断、RPC + S2S 双通道一致性）与 GitHub Actions CI | ticket-delivery | U3-01、U3-02  | 已完成 | 12-08 |

### 阶段 4：线上部署与多游戏门户（`mir2worker` / `stone-age-worker`）接入验收（第一期）

| 编号  | 任务                                                                                                                                                                                         | 模块文档           | 依赖      | 状态   | 更新  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | --------- | ------ | ----- |
| U4-01 | 创建生产 `UC_KV`、注入 `QQ_APP_ID` / `QQ_APP_KEY`（及按需 `UC_S2S_KEYS_JSON`）、绑定自定义域 `uc.uaauu.com` 并完成线上发布                                                                   | deploy-integration | U3-03、D4 | 已完成 | 12-08 |
| U4-02 | 改造 `mir2worker`（`mir2.178887.xyz`）及 `stone-age-worker` 对接 `uc-worker`（`oauth_nonce` Cookie + `UC_AUTH` 验票，移除下游游戏 Worker 内的 `QQ_APP_KEY`），完成跨主域多游戏端到端登录验收 | deploy-integration | U4-01     | 已完成 | 12-08 |

### 阶段 5：平台级统一通行证升级（第二期按需开启）

| 编号  | 任务                                                                                                                                               | 模块文档    | 依赖      | 状态   | 更新  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------- | ------ | ----- |
| U5-01 | 挂载 Cloudflare D1（`UC_DB`），实现全局 `passport_accounts` / `passport_identities` 映射并在 `ConsumedTicketPayload.passportUid` 下发全局通行证 ID | passport-d1 | U4-02、D2 | 未开始 | 12-08 |

---

## 5. 阶段总览

| 阶段                               | 所属期         | 任务数 | 已完成 | 状态   |
| ---------------------------------- | -------------- | ------ | ------ | ------ |
| 准备                               | 准备           | 1      | 1      | 已完成 |
| 阶段 1：工程底座与白名单防线       | 第一期         | 3      | 3      | 已完成 |
| 阶段 2：多渠道适配器与 QQ 握手     | 第一期         | 3      | 3      | 已完成 |
| 阶段 3：票据签发、双通道核销与测试 | 第一期         | 3      | 3      | 已完成 |
| 阶段 4：线上部署与多游戏接入验收   | 第一期         | 2      | 2      | 已完成 |
| 阶段 5：Cloudflare D1 统一通行证   | 第二期（预留） | 1      | 0      | 未开始 |

---

## 6. 变更记录

| 日期       | 变更                                                                                                                                                                                                                             | 涉及文档                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 2026-12-08 | 建立基线：完成 `uc-worker` 的 `DESIGN.md`、`ARCHITECTURE.md`、`PLAN.md` 三份基线文档                                                                                                                                             | 三份                                                         |
| 2026-12-08 | 完成阶段 1~3 全部代码实现与 `workerd` 契约测试（`U1-01..U3-03`），并完成 `mir2worker` 侧 `uc-worker` RPC/S2S 双通道及 `mir2_oauth_nonce` 防 Login CSRF 接入改造                                                                  | `PLAN.md`、`modules/*.md`、`mir2worker`                      |
| 2026-12-08 | 完成生产 `UC_KV`（`ef4b6f9c168a4ba4a9fac006536407ad`）、`MIR2_KV`（`3d8ce6eb987e45ff879a9be5fcc6ac0e`）与 `mir2-releases` R2 创建，线上部署 `https://uc.uaauu.com` 与 `https://mir2.178887.xyz` 并挂载 `UC_AUTH` Service Binding | `PLAN.md`、`modules/deploy-integration.md`、`wrangler.jsonc` |
