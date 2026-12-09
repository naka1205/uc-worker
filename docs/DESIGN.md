# uc-worker 设计架构

版本：0.1 · 日期：2026-12-08 · 归属分期：**公共认证底座（第一期认证中枢 / 第二期统一通行证）**

> 采用 **Cloudflare Workers 纯后端无界面多渠道认证网关（Headless Multi-Provider OAuth Broker & User Center）**架构，绑定备案合规域名 `https://uc.uaauu.com`（兼容已审批 QQ 互联回调地址 `https://uc.uaauu.com/back/qq`），为部署于 `*.178887.xyz` 的多款独立游戏门户（如 `mir2.178887.xyz`、`sa.178887.xyz` 及后续新游）提供集中式第三方身份认证、密钥收敛与跨主域安全票据交付服务。

本文说明 `uc-worker` **做什么、为什么采用纯后端用户中心定位、系统边界以及两阶段平滑演进策略**；Cloudflare 资源绑定、RPC/S2S 验票协议与安全规范见 [技术架构](ARCHITECTURE.md)，任务排期与状态台账见 [实施计划](PLAN.md)。

---

## 1. 一句话定位与核心目标

`uc-worker` 是部署在 Cloudflare 全球边缘网络上的**多游戏统一第三方认证与用户中心服务（`https://uc.uaauu.com`）**：它本身**不承载任何游戏宣传门户页面、安装包分发或具体游戏业务内容**，仅作为纯粹的身份认证基础设施，统一托管 QQ 互联、微信开放平台、Google、Steam、Apple 等第三方渠道的 OAuth / OpenID 握手与密钥，将第三方身份归一化后，通过**短时一次性票据（One-Time Ticket）+ Cloudflare Service Binding 内网 RPC（兼容 HMAC S2S 回退）**安全交付给各游戏独立官网（`*.178887.xyz`）。

### 为什么定位为「纯后端用户中心」而非「带门户页面的游戏中心」

1. **备案域名与开放平台资质风控隔离（首要原则）**：
   - `uaauu.com` 承载着 ICP 备案主体与腾讯 QQ 互联 / 微信开放平台等渠道的回调域名白名单资质，属于一旦受损就会波及全部游戏登录的核心稀缺资产；而各游戏官网运行在独立业务域名 `*.178887.xyz`。
   - `uc.uaauu.com` 不渲染任何游戏宣传、下载、充值页面，并通过 `robots.txt` 与 `X-Robots-Tag: noindex, nofollow` 屏蔽搜索引擎收录，彻底切断单一子游戏版权/运营巡检风险向备案主域名的传导；未来任意游戏更换业务域名，仅需在 `uc-worker` 白名单注册表修改一行配置，无需重新申报第三方开放平台回调域。
2. **玩家登录链路无感丝滑、尊重各游戏独立视觉品牌**：
   - 各游戏门户（如暗金复古风的 [mir2worker](../../mir2worker) 与史前部落石刻风的 [stone-age-worker](../../Stoneage/stone-age-worker)）均拥有高度定制的官网与 `/account` 账号中心。
   - `uc.uaauu.com` 全程仅执行毫秒级 `HTTP 302` 认证跳转，玩家从 `mir2.178887.xyz` 点击登录、完成 QQ/微信授权到跳回 `mir2.178887.xyz/account`，全程无跨站 UI 割裂感。
3. **聚合导流门户与认证底座职责解耦**：
   - 若未来需要展示旗下全部游戏的「游戏中心/聚合大厅」，应独立部署于 `www.178887.xyz`（或 `178887.xyz` 根域），严格遵循**「展示引流在 `178887.xyz`，合规认证在 `uc.uaauu.com`」**的分离原则。

### 与生态其他仓库的边界

| 角色                                                                         | 负责                                                                                                                                                                                                                                                                                                           | 不负责                                                                                                                                           |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`uc-worker`（本项目，`uc.uaauu.com`）**                                    | 集中保管 `QQ_APP_ID`/`QQ_APP_KEY` 等全部第三方开放平台密钥、维护游戏回调域名严格白名单（`GAME_REGISTRY`）、托管 `/oauth/:provider/start` 与 `/back/:provider` 握手、输出归一化第三方身份、签发与单次核销 60s 一次性 `ticket`（支持 Service Binding RPC 与 S2S HTTP 双通道）；第二期可选维护全局 `passport_uid` | 渲染任何游戏官网/大厅宣传页面、分发游戏客户端或热更素材、存储各老游戏本地服务端密码哈希、直连各游戏私有 MySQL / MariaDB、种立长期玩家会话 Cookie |
| **各游戏门户 Worker（`mir2worker`、`stone-age-worker` 等，`*.178887.xyz`）** | 渲染各自游戏官网与账号中心、在游戏域名下种 `oauth_nonce` 防 Login CSRF Cookie、向 `uc-worker` 发起登录并在回调时调用 `UC_AUTH.consumeTicket` 核销票据、与各自游戏 `*-api` 交互完成本地账号查询/首次注册绑定、签发各游戏域下的 `HttpOnly` 登录会话 Cookie                                                       | 保管 `QQ_APP_KEY` / `WECHAT_APP_SECRET` 等第三方开放平台密钥、直接请求 `graph.qq.com` 等第三方换票接口                                           |
| **各游戏私有后端（`mir2api`、`stone-age-api` 等）**                          | 维护各自游戏数据库中的 `account` 表与 `oauth_identities`（`UNIQUE(provider, openid)`）真源、执行各自游戏服务端密码哈希规则（如 `mir2server` 或 `stone-age-server` 600k PBKDF2）                                                                                                                                | 面向公网浏览器暴露 OAuth 路由或感知第三方开放平台 `client_secret`                                                                                |

---

## 2. 范围界定

### 包含范围

1. **多游戏白名单注册与跨主域路由防线**：
   - 以静态/受控配置维护 `gameId`（如 `mir2`、`sa`）到回调地址模板（如 `https://mir2.178887.xyz/auth/{provider}/callback`）的严格映射。
   - 生产环境强制启用目标域名后缀守卫（仅允许白名单根域如 `*.178887.xyz` 且必须为 `https://`），从根源杜绝 Open Redirect 授权码与票据劫持。
2. **多渠道 OAuth / OpenID 适配器体系（Provider Adapter）**：
   - 首期完整落地 **QQ 互联（`provider = "qq"`）**，严格锁定回调地址 `https://uc.uaauu.com/back/qq`，拉取 `openid`、`unionid`（`unionid=1`）、昵称与头像。
   - 统一抽象 `/oauth/:provider/start` 与 `GET|POST /back/:provider` 路由及 `NormalizedOAuthProfile` 标准数据结构，预留微信（`wechat`）、Google（`google`）、Steam（`steam` OpenID 2.0）、Apple（`apple` `form_post`）适配器接入槽位。
3. **一次性 `state` 防重放与 60 秒不透明 `ticket` 核销机制**：
   - 授权发起时在 `UC_KV` 生成单次消费 `state`（TTL 300s），绑定 `{ provider, gameId, nonce }`；回调入口立即校验并销毁。
   - 换取第三方身份成功后签发高熵不透明 `ticket`（TTL 60s），浏览器回跳 URL 仅携带 `?ticket=<opaque>`，**绝不在 URL、浏览器历史或 Referer 中暴露 `openid` / `unionid` / 昵称等明文隐私**。
   - 提供 **Cloudflare Service Binding RPC（`UcAuthRpc.consumeTicket`，同账号首选）** 与 **HMAC-SHA256 签名 HTTP 接口（`POST /v1/internal/tickets/consume`，跨账号/异构后端/独立本地联调兜底）** 两种核销方式，强制校验 `ticket.gameId === callerGameId` 防跨游戏串票。
4. **本地联调仿真模式（Fail-Closed Mock Guard）**：
   - 内置 `/oauth/:provider/mock-authorize` 极简本地联调模拟授权页，支撑在未配置真实开放平台密钥时完成 `mir2worker` / `stone-age-worker` ↔ `uc-worker` 全链路闭环测试；生产环境强制物理关闭并返回 `404`。

### 明确不包含

- 任何面向玩家的首页大厅、游戏排行榜、新闻资讯、充值收银台或客户端下载托管。
- 在 `uc.uaauu.com` 域下维护长期玩家登录态（SSO 长会话）——第一期坚持无长会话设计，每次登录即用即焚，保持极致无状态与合规洁净度。
- 替代 `mir2api` 或 `stone-age-api` 校验游戏客户端直连游戏服（`mir2server` / `stone-age-server`）的本地账密。

---

## 3. 核心业务设计

### 3.1 跨主域双因子防 CSRF / 防串票闭环

由于 `mir2.178887.xyz` 与 `uc.uaauu.com` 跨顶级域，完整安全闭环由两段令牌协同完成：

1. **游戏侧浏览器绑定因子（`nonce`）**：玩家访问 `https://mir2.178887.xyz/auth/qq/login` 时，游戏 Worker 生成高熵随机 `nonce`，写入 `mir2.178887.xyz` 域下的 `HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=300` Cookie，随后 `302` 跳转 `https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=<nonce>`。
2. **认证中枢状态因子（`state` → `ticket`）**：`uc-worker` 生成单次 `state` 关联 `{ gameId: "mir2", nonce }` 去往第三方平台；第三方回调 `https://uc.uaauu.com/back/qq` 后，`uc-worker` 销毁 `state`、换取归一化身份并封装进 60 秒单次 `ticket`（内含原 `gameId` 与 `nonce`），`302` 跳回 `https://mir2.178887.xyz/auth/qq/callback?ticket=<ticket>`。
3. **核销与绑定校验**：`mir2worker` 调用 `consumeTicket(ticket, "mir2")` 取出并销毁 `ticket`，核对返回的 `nonce` 与当前浏览器携带的 `HttpOnly` `oauth_nonce` Cookie 恒定时间相等。
   - **防御效果**：即便攻击者用自己的 QQ 走完前半程截获了合法 `?ticket=...` 链接诱导受害者点击，因受害者浏览器没有攻击者的 `oauth_nonce` Cookie，回调将被 `100%` 拒绝（彻底免疫 Login CSRF）；同时 `mir2` 无法核销签发给 `sa` 的 `ticket`（彻底免疫跨游戏串票）。

### 3.2 多游戏共享同一开放平台应用的身份语义

- 所有游戏共用 `uc.uaauu.com` 名下的同一个 `QQ_APP_ID`（及未来的 `WECHAT_APP_ID` 等），同一自然人在不同游戏登录时，`uc-worker` 返回的 `(provider, openid)` 与 `unionid` 一致。
- **第一期（各游戏独立账号库）**：各游戏后端（如 `mir2api`、`stone-age-api`）各自拥有独立的 `oauth_identities` 表（`UNIQUE KEY (provider, openid)`）与 `account` 表，天然允许同一 QQ 玩家在《传奇》和《石器时代》分别注册/绑定符合各自服务端规范的游戏账号（例如传奇 `3..20` 位字母数字账号 vs 石器 `3..63` 位账号 + `12..127` 位强密码），互不耦合、故障隔离。

### 3.3 两阶段平滑演进路线（从「认证中枢」到「统一通行证」）

| 维度                                     | 第一期（当前基线：轻状态认证中枢 Auth Broker）                            | 第二期（未来按需扩展：统一通行证中心 Unified Passport）                                 |
| ---------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **存储依赖**                             | 仅 `UC_KV`（短时 `state` / `ticket` / S2S 防重放 nonce），无数据库        | 挂载 Cloudflare D1（`UC_DB`），新增全局 `passport_accounts` 与 `passport_identities` 表 |
| **返回票据载荷**                         | `{ gameId, nonce, passportUid: null, profile }`                           | `{ gameId, nonce, passportUid: "u_...", profile }`（向下 100% 兼容第一期契约）          |
| **老游戏接入（`mir2` / `sa`）**          | 读取 `profile`（`provider` + `openid` / `unionid`）映射本地游戏 `account` | **零代码改动**，继续读取 `profile` 走原有本地游戏 `account` 绑定进服                    |
| **自研新游接入（如 `GameStudio` 新游）** | 按需使用 `profile`                                                        | 直接采信全局唯一 `passportUid` 免重复注册一键进服，支持多渠道绑同一通行证               |

### 3.4 异常与取消授权的优雅回退

- **玩家在第三方页面取消授权或上游短暂超时**：若 `state` 已合法解析出所属 `gameId` 与 `nonce`，`uc-worker` **不在 `uc.uaauu.com` 停留展示复杂页面**，而是直接 `302` 跳回该游戏注册回调地址 `?error=<error_code>&nonce=<nonce>`，由各游戏官网按自身视觉风格展示友好重试提示。
- **无法识别来源游戏的非法请求**（如缺失/伪造/过期 `state` 或未知 `game` 参数）：绝不执行外部重定向，直接在边缘返回纯文本/极简无品牌 JSON 或静态状态码（`400` / `404`），并附带 `Cache-Control: no-store`。

---

## 4. 验收标准

| 阶段                               | 完成标准                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **多游戏 QQ 授权与跨主域验票闭环** | `mir2`（`mir2.178887.xyz`）与 `sa`（`sa.178887.xyz`）等至少 2 个注册游戏共用 `https://uc.uaauu.com/back/qq` 完成授权跳转、`ticket` 签发与 Service Binding / S2S 核销闭环；游戏 Worker 零 `QQ_APP_KEY` 配置即可完成玩家登录与首次绑定                                                  |
| **安全红线与防绕过核验**           | 未注册 `gameId`、非白名单回跳域名、重放/过期的 `state` 与 `ticket`、跨游戏冒领 `ticket`（如用 `mir2` 身份核销 `sa` 的 `ticket`）100% 拦截；生产环境 `OAUTH_MOCK` 强制失效（`/mock-authorize` 返回 `404`）；回跳响应头包含 `Referrer-Policy: no-referrer` 与 `Cache-Control: no-store` |
| **多渠道扩展与合规洁净度**         | 新增任一第三方渠道仅需实现 `OAuthProviderAdapter` 并注入对应 Secret，无需改动验票 RPC/S2S 契约与下游游戏数据库表结构；`GET /` 与 `/robots.txt` 不含任何游戏内容且禁止爬虫索引                                                                                                         |

---

## 5. 已定事项与待确认（Decisions）

| 编号 | 事项                                                                                                                                                                                                       | 状态   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| D1   | `uc-worker` 定位为纯后端无门户页面的多渠道统一认证中心，部署于 `https://uc.uaauu.com`，QQ 互联回调固定为 `https://uc.uaauu.com/back/qq`                                                                    | 已确认 |
| D2   | 第一期采用轻状态认证中枢（仅 `UC_KV`，不建统一账号库），票据结构预留 `passportUid: string \| null` 支撑第二期平滑挂载 Cloudflare D1 升级统一通行证                                                         | 已确认 |
| D3   | 同 Cloudflare 账号下各游戏 Worker 优先通过 Service Binding RPC（`UcAuthRpc.consumeTicket`）内网零延迟核销票据，同时提供 HMAC-SHA256 签名的 `POST /v1/internal/tickets/consume` 作为跨账号/本地独立联调通道 | 已确认 |
| D4   | `uaauu.com` 与 `178887.xyz` 是否托管于同一 Cloudflare 账号（决定线上生产环境启用 Service Binding RPC 还是走 S2S HTTP 通道）                                                                                | 已确认 |
| D5   | 除首期必选的 QQ 互联（`qq`）外，下一批优先接入的第三方渠道清单与优先级（如微信开放平台 `wechat`、Google、Steam）                                                                                           | 待确认 |
