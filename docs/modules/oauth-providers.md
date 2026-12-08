# 多渠道适配器与 QQ 互联握手

对应任务：U2-01、U2-02、U2-03

## 范围

实现 `OAuthProviderAdapter` 标准多渠道接口与 `NormalizedOAuthProfile` 归一化身份模型、基于 `UC_KV` 的 300 秒单次消费 `state` 服务、`/oauth/:provider/start` 与 `GET|POST /back/:provider` 通用握手路由、QQ 互联首发适配器（锁定 `https://uc.uaauu.com/back/qq`），以及非生产本地联调 `mock-authorize` 仿真页和微信/Google/Steam/Apple 预留适配器槽位。

## 设计细化

- **严格锁定备案回调地址**：生产环境下 `UC_PUBLIC_ORIGIN = "https://uc.uaauu.com"`，`qqProviderAdapter` 在 `authorize` 跳转与 `token` 换票两步固定使用 `redirect_uri = "https://uc.uaauu.com/back/qq"`，与腾讯开放平台备案回调地址完全一致。
- **一次性 `state` 防重放与渠道匹配**：`oauth:state:<40位hex>` 绑定 `{ provider, gameId, nonce, ipHash }`；回调进入 `/back/:provider` 时先读取并立即 `delete`，且核验 `stateEntry.provider === provider`，任何过期、篡改、跨渠道混用或重放请求直接返回 `400 CSRF_STATE_INVALID`，绝不执行重定向。
- **兼容 `GET` 与 `POST form_post` 回调**：`/back/:provider` 同时支持 `GET` 查询参数（QQ、微信、Google、Steam）与 `POST` 表单请求体（Sign in with Apple `response_mode=form_post`）。
- **取消授权优雅回退**：当用户在第三方授权页点击取消或上游接口异常时，在 `state` 已合法核验的前提下携带 `?error=<code >&provider=<provider>&nonce=<nonce>` 跳回对应游戏官网，避免用户滞留在无界面的 `uc.uaauu.com`。

## 接口

- `GET /oauth/:provider/start?game=<gameId>&nonce=<16..128位URL安全串>` → `302 Found`
- `GET /oauth/:provider/mock-authorize`（仅非生产本地域名 + `OAUTH_MOCK=true` 且未配真实密钥时启用，生产环境返回 `404`）
- `GET|POST /back/:provider`（QQ 互联为 `GET /back/qq`）→ `302 Found` 至 `https://<game>.178887.xyz/auth/<provider>/callback?ticket=<48位hex>`

## 实现记录

- `src/providers/{types,qq,placeholders,index}.ts`
- `src/services/state-service.ts`
- `src/routes/oauth.ts`

## 验证

- `tests/uc-worker.test.ts`：覆盖真实 `graph.qq.com` 三步换票（`token?fmt=json` → `me?unionid=1` → `get_user_info`）仿真、多游戏（`mir2` + `sa`）共用 `https://uc.uaauu.com/back/qq` 分流、用户取消回退、`POST /back/:provider` 表单回调、以及生产环境下未启用渠道与 `mock-authorize` 严格 Fail-Closed 测试。

## 遗留问题

- 微信（`wechat`）、Google、Steam、Apple 真实线上换票逻辑待 D5 确认渠道接入优先级与申请对应开放平台凭证后在各自适配器内激活。
