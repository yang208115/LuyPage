# LuyCA & NekOps 上游最小权限只读授权与跨域 mTLS 预检配合指南

为严格满足 [WORKSPACE_PRD.md](./WORKSPACE_PRD.md) §2.3 零高权限私钥驻留原则，`LuyPage` 采取**读写分离双通道架构**：

1. **服务端后台只读聚合通道（L2）**：`LuyPage` VPS 容器仅挂载唯一绑定的 `workload` 只读身份证书（通过 `LUYPAGE_WORKLOAD_IDENTITY_ID` + `LUYPAGE_WORKLOAD_CERT_PATH` 锁定，拒绝任何其他 `workload`、`personal` 或 `admin` 身份）。
2. **浏览器原生 mTLS 特权直连通道（L3）**：所有 7 项特权动作（SSH 签发、TLS/叶证书签发、创建身份、生成一次性注册令牌、级联注销身份、NekOps 节点巡检、资产续期）均由主人浏览器直接携带本机 `admin` / `personal` 证书请求 `https://ca.int.lyuy.top` 与 `https://ops.int.lyuy.top`，上游审计日志直接记录真实个人身份与证书序列号。

本仓库的参考契约实现与四角色读写/预检矩阵校验见 [upstream-contract.ts](../apps/api/src/node/upstream-contract.ts)。上线前请在上游 `LuyCA` 与 `NekOps`（或前置反向代理）启用以下两项最小配合：

---

## 1. 独立处理浏览器 `OPTIONS` 跨域预检（不依赖预检携带客户端证书）

根据 Fetch / CORS 规范，浏览器在跨域 `credentials: 'include'` 请求的 `OPTIONS` 预检阶段**不保证携带 mTLS 客户端证书**：

- TLS 层保持 `VerifyClientCertIfGiven`（Go）或 `requestCert: true, rejectUnauthorized: false`（Node TLSv1.3），在应用中间件中校验客户端证书；
- 在客户端证书鉴权之前先处理 `OPTIONS` 预检，仅对精确匹配 `https://page.int.lyuy.top` 的 `Origin` 返回：

```http
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: https://page.int.lyuy.top
Access-Control-Allow-Credentials: true
Access-Control-Allow-Methods: GET, POST, PATCH, OPTIONS
Access-Control-Allow-Headers: Accept, Content-Type, X-LuyCA-Request
Access-Control-Max-Age: 600
Vary: Origin
```

- 同时在 `LuyCA` 的 `requireAdmin` CSRF 防护中：当 `r.Header.Get("Origin") == cfg.AllowedWorkspaceOrigin`（即 `https://page.int.lyuy.top`）且携带 `X-LuyCA-Request: 1` 与有效 `admin` mTLS 客户端证书时，放行 `Sec-Fetch-Site: same-site`（同父域 `*.lyuy.top`）。

---

## 2. 仅向绑定的唯一 `LUYPAGE_WORKLOAD_IDENTITY_ID` 开放只读摘要 GET

严禁向所有 `workload` 角色无差别开放管理接口，必须同时校验 `role == "workload"`、`trustDomain == "luyca.internal"` 且 `identity.ID == LUYPAGE_WORKLOAD_IDENTITY_ID`：

### LuyCA 只读白名单（仅 `GET`）
- `GET /api/v1/admin/overview`
- `GET /api/v1/admin/identities`
- `GET /api/v1/admin/certificates`
- `GET /api/v1/admin/templates`
- 其余管理接口（`settings`、`backup/export`、`audits` 及全部 `POST`/`PUT`/`PATCH`）继续严格执行 `requireAdmin`。

### NekOps 只读白名单（仅 `GET`）
- `GET /api/v1/overview`
- `GET /api/v1/nodes`
- `GET /api/v1/monitors`
- `GET /api/v1/assets`
- 其余运维与变更接口（`POST /api/v1/ops/nodes/:id/inspect`、Web 终端、`PATCH /api/v1/assets/:id`、`tokens`、`wecom`）继续严格要求 `admin` 身份。
