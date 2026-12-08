# 线上部署与多游戏门户接入

对应任务：U4-01、U4-02

## 范围

定义 `uc-worker`（`https://uc.uaauu.com`）生产环境发布规程、与下游游戏门户（`mir2worker` `https://mir2.178887.xyz`、`stone-age-worker` `https://sa.178887.xyz` 及后续 `xx.178887.xyz`）的双通道接入步骤、本地多 Worker 联合联调与线上全链路验收清单。

---

## 设计细化

### 1. `uc-worker`（`https://uc.uaauu.com`）生产部署步骤

1. **创建生产 `UC_KV` 命名空间**：

   ```bash
   cd /Users/naka/Game/uc-worker
   npx wrangler kv namespace create UC_KV --env production
   ```

   将输出的 32 位真实 Namespace `id` 回填至 `wrangler.jsonc` 的 `env.production.kv_namespaces[0].id`，执行 `npm run types` 确认绑定同步。

2. **注入生产 Secrets（全部第三方开放平台密钥仅在此注入一次）**：

   ```bash
   npx wrangler secret put QQ_APP_ID --env production
   npx wrangler secret put QQ_APP_KEY --env production
   # 可选：若下游某款游戏不在同一 Cloudflare 账号、需走 HTTP S2S 兜底验票时注入：
   # npx wrangler secret put UC_S2S_KEYS_JSON --env production
   ```

3. **预检与发布**：
   ```bash
   npm run types && npm run typecheck && npm run lint && npm test
   npx wrangler deploy --dry-run --env production
   npx wrangler deploy --env production
   ```
   在 Cloudflare Dashboard -> Workers & Pages -> `uc-worker` -> **Settings -> Domains & Routes** 绑定自定义域名 `uc.uaauu.com`。确认腾讯开放平台网站应用回调地址配置为 **`https://uc.uaauu.com/back/qq`**。

---

### 2. 下游游戏门户（以 `mir2worker` `mir2.178887.xyz` 为例）接入配置

`mir2worker` 代码已完成统一认证中枢适配（`src/lib/uc-client.ts` 与 `src/routes/oauth-qq.tsx`），生产环境默认开启 `UC_BASE_URL = "https://uc.uaauu.com"` 与 `UC_GAME_ID = "mir2"`，无需再向 `mir2worker` 注入 `QQ_APP_ID` / `QQ_APP_KEY`：

- **方式 A（首选・同 Cloudflare 账号 Service Binding 内网 RPC）**：
  在 `uc-worker` 完成首次生产部署后，取消 `mir2worker/wrangler.jsonc` `env.production` 中的 `services` 注释：
  ```jsonc
  "services": [
    { "binding": "UC_AUTH", "service": "uc-worker", "entrypoint": "UcAuthRpc" }
  ]
  ```
  执行 `npx wrangler deploy --env production` 并绑定 `mir2.178887.xyz`。
- **方式 B（兜底・跨 Cloudflare 账号 S2S HMAC-SHA256 HTTP）**：
  无需开启 `services` 绑定，在 `uc-worker` 的 `UC_S2S_KEYS_JSON` 中登记 `mir2_portal` 密钥，并在 `mir2worker` 注入 `UC_S2S_KEY_ID` 与 `UC_S2S_SECRET` 即可。

---

### 3. 本地双 Worker 联合联调命令

无需申请真实 QQ 密钥即可在本地同时启动 `uc-worker` 与 `mir2worker` 验证跨端口/跨主域全流程：

```bash
# 终端 1：启动 uc-worker（端口 8790，默认开启本地 OAUTH_MOCK）
cd /Users/naka/Game/uc-worker
npm run dev

# 终端 2：启动 mir2worker（端口 8787）或使用 wrangler 多配置挂载 Service Binding：
cd /Users/naka/Game/mir2worker
npx wrangler dev -c wrangler.jsonc -c ../uc-worker/wrangler.jsonc
```

---

## 接口

- `GET https://uc.uaauu.com/oauth/qq/start?game=mir2&nonce=<nonce>`
- `GET https://uc.uaauu.com/back/qq?code=<code>&state=<state>`
- Service Binding RPC：`env.UC_AUTH.consumeTicket({ ticket, gameId })`
- S2S HTTP：`POST https://uc.uaauu.com/v1/internal/tickets/consume`

## 实现记录

- `uc-worker`：`wrangler.jsonc`、`src/{index,rpc,env}.ts`、`src/routes/{system,oauth,internal}.ts`
- `mir2worker`：`src/lib/uc-client.ts`、`src/routes/oauth-qq.tsx`、`src/env.ts`、`wrangler.jsonc`、`tests/worker.test.ts`

## 验证

- `uc-worker` 与 `mir2worker` 两侧 `npm run types`、`npm run typecheck`、`npm run lint`、`npm test` 及 `npx wrangler deploy --dry-run --env production` 均已通过。

## 遗留问题

- 待真实生产窗口按 D4 注入 Cloudflare 生产 `UC_KV` ID、绑定 `uc.uaauu.com` 与 `mir2.178887.xyz` 域名后执行线上实网扫码验收。
