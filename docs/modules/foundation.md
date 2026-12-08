# 工程底座与游戏白名单防线

对应任务：U1-01、U1-02、U1-03

## 范围

建立 `uc-worker` Cloudflare Workers + Hono 4 工程骨架、双环境（`default` / `env.production`）Logs & Traces 可观测性与绑定类型生成、Web Crypto 安全原语、`AUTH_RATE_LIMITER` 原生限流 + `UC_KV` 容错降级、纯净无业务内容的系统路由（`/health`、`/`、`/robots.txt`），以及多游戏白名单注册表（`GAME_REGISTRY`）与生产环境根域名后缀防篡改硬守卫。

## 设计细化

- **纯后端合规洁净度**：根路径 `/` 与 `/health` 仅返回技术状态 JSON，全站响应注入 `X-Robots-Tag: noindex, nofollow` 并由 `/robots.txt` 返回 `Disallow: /`，杜绝在备案域名 `uc.uaauu.com` 暴露任何游戏业务宣传或被搜索引擎索引。
- **生产环境双层防 Open Redirect 硬防线**：
  1. 绝不接受请求参数传入回跳 URL，仅接受 `2~24` 位受控 `gameId`（如 `mir2`、`sa`），由 `src/registry/games.ts` 查表展开 `callbackTemplate`。
  2. 当 `ENVIRONMENT === "production"` 时，强制要求展开后的回调 URL 协议为 `https:` 且主机名严格命中 `ALLOWED_CALLBACK_ROOT_DOMAINS`（如 `*.178887.xyz`，带前导点边界匹配，阻断 `evil178887.xyz` 伪造后缀攻击）；即便在非生产环境，也仅放行白名单生产根域或本机开发/测试域名（`localhost` / `127.0.0.1` / `example.com`）。
- **边缘原生限流优先 + KV 写限流容错**：优先调用 `env.AUTH_RATE_LIMITER.limit()`，缺省回退至 `UC_KV` 固定时间窗计数并包裹 `try/catch`，避免高频并发触发 KV 单键每秒 1 次写限流而导致 `500`。

## 接口

- `GET /health` → `200 OK` `{ "ok": true, "service": "uc-worker" }`
- `GET /` → `200 OK` `{ "ok": true, "service": "uc-worker", "mode": "headless-auth-broker" }`
- `GET /robots.txt` → `200 OK` `User-agent: *\nDisallow: /\n`

## 实现记录

- `package.json`、`tsconfig.json`、`vitest.config.ts`、`eslint.config.js`、`wrangler.jsonc`
- `src/env.ts`、`src/lib/{crypto,logger,rate-limit,s2s-auth}.ts`
- `src/registry/games.ts`、`src/routes/system.ts`

## 验证

- 由 `tests/uc-worker.test.ts` 覆盖系统路由安全头、未知 `gameId` 拦截、生产环境 `http://` 与非白名单域名（含 `evil178887.xyz` 伪后缀）拦截、原生 `RateLimit` 与 `UC_KV` 回退限流测试。

## 遗留问题

- 生产上线前需创建真实 `UC_KV` Namespace 并将 32 位 ID 回填至 `wrangler.jsonc` 的 `env.production.kv_namespaces[0].id`。
