# HTTP API v1

固定前缀 `/api/label-print`。打印登记沿用既有的 `/confirm` 路径。所有路由都验证身份和权限。JSON 响应用 UTF-8 并禁止缓存。POST 使用 `Content-Type: application/json`，正文上限 64 KiB。

| 方法和路径 | 权限 | 请求及成功响应 |
| --- | --- | --- |
| GET `/jobs` | `labels:print` | 可选 `orderId` 或 `unitId`，可加 `q`；返回 `{ items }` |
| POST `/confirm` | `labels:print` | 已有码单件的打印登记正文；返回 `{ result: { count } }` |
| GET `/drafts/{draftId}/items` | `labels:print` | 返回 `{ items }`，待分配项目的 `code` 为 `null` |
| POST `/drafts/{draftId}/allocate` | `labels:allocate` | `{ requestId, ids }`；返回已有码的 `{ items }` |
| POST `/drafts/{draftId}/confirm` | `labels:print` | 草稿打印登记正文；返回 `{ result: { count } }` |

成功响应一律为 HTTP 200。`orderId` 和 `unitId` 可省略，至多传一个。`q` 去掉首尾空白后最多 100 字符，样例按码、机型及配件名称匹配。列表返回当次最多 50 件，数据较多时按批次、单件或关键字查询。

`GET /jobs?unitId=sample-1` 响应示例：

```json
{
  "items": [
    {
      "id": "sample-1",
      "code": "000001000001",
      "model": "示例设备 A",
      "part": "显示组件",
      "grade": "A",
      "price": 88,
      "prints": 0,
      "status": "可打印"
    }
  ]
}
```

`prints` 是已登记的打印次数。工作台按 `prints > 0` 显示「已提交打印」，其余显示「未提交打印」。`status` 由宿主提供，例如「可打印」或「草稿」。

每次写请求提交 1–50 个不同 ID。项目、批次与草稿 ID 允许 1–80 个 ASCII 字母、数字、`_`、`-`、`.` 或 `:`。`requestId` 允许 1–80 个 ASCII 字母、数字、`_` 或 `-`。单件码为 6–14 位数字字符串，保留前导零。

## 调用示例

以下命令使用默认本机样例数据。写请求仅登记样例流水，可用于验证 API。

```sh
api='http://127.0.0.1:4173/api/label-print'

curl -fsS "$api/jobs?orderId=BATCH-01"

curl -fsS "$api/confirm" \
  -H 'Content-Type: application/json' \
  -d '{"requestId":"practice-confirm-01","ids":["sample-1"],"codes":{"sample-1":"000001000001"}}'

curl -fsS "$api/drafts/DRAFT-01/items"

allocated=$(curl -fsS "$api/drafts/DRAFT-01/allocate" \
  -H 'Content-Type: application/json' \
  -d '{"requestId":"practice-allocate-01","ids":["draft-1"]}')

draft_code=$(printf '%s' "$allocated" | node -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).items[0].code')

curl -fsS "$api/drafts/DRAFT-01/confirm" \
  -H 'Content-Type: application/json' \
  -d "{\"requestId\":\"practice-draft-print-01\",\"ids\":[\"draft-1\"],\"codes\":{\"draft-1\":\"$draft_code\"}}"
```

两个登记请求成功时均返回 `{"result":{"count":1}}`。启用令牌的演示需要在每次调用传入 `Authorization: Bearer <访问令牌>`。分配接口将草稿项目与已有或新分配的码关联，分配保留策略与转正式单件流程由宿主管理。

登记正文的 `codes` 必须与 `ids` 一一对应。服务端在同一事务中核验每件的当前状态和码快照，再写入次数、流水和回执。任一件校验失败则整批回滚。

工作台自动登记 DP26 已接受的件，以及浏览器已交给系统打印的件。浏览器无法取得实际出纸结果。iOS 分享与 Excel 导出保留原有打印状态。

请求以主体和 `requestId` 持久去重。同一主体以同一编号重试相同内容会收到原回执，ID 的排列顺序不影响重试。改变操作、范围或正文时复用同一个编号会返回 `REQUEST_ID_CONFLICT`。遇到网络错误或 5xx 可以使用原编号和正文重试登记，避免再次发送到设备。实际补打应继续使用原单件码，打印后以新编号登记。

错误结构为 `{ "error": { "code": "...", "message": "..." } }`。

| HTTP | 业务场景 |
| --- | --- |
| 400 | `INVALID_REQUEST` 请求字段、范围或 Content-Type 无效；`INVALID_JSON` JSON 无效 |
| 401 / 403 | `UNAUTHENTICATED` 缺少有效身份；`FORBIDDEN` 缺少权限；演示服务也可能返回 `ORIGIN_DENIED` |
| 404 / 405 | `NOT_FOUND` 路径无效；`METHOD_NOT_ALLOWED` 方法无效，允许值见响应头 `Allow` |
| 409 | `ITEM_NOT_PRINTABLE`、`CODE_CHANGED`、`DRAFT_NOT_ALLOCATABLE`、`REQUEST_ID_CONFLICT` |
| 413 | `BODY_TOO_LARGE` 正文超过限制 |
| 500 | `INTERNAL_ERROR` 服务错误，重试时保留原请求编号和正文 |

## Node 宿主接线

```js
import { createLabelApi } from 'muchen-label-print/server'

const labels = createLabelApi({
  authenticate: req => sessions.verify(req), // 校验会话，返回含稳定 id 的主体
  authorize: (user, permission, scope) => permissions.canUseLabels(user, permission, scope),
  listItems: (user, scope) => store.findVisibleLabels(user, scope),
  transact: work => store.withLabelTransaction(work),
})

export async function handle(req, res) {
  if (await labels(req, res)) return
  return existingRoutes(req, res)
}
```

`sessions`、`permissions`、`store` 和 `existingRoutes` 是宿主实现。可运行的接线见 `demo/server.mjs` 和 `demo/sqlite.mjs`。同源 Cookie 会话接入应验证会话、对写请求校验来源或 CSRF，核对用户/租户对单件的访问。不提供草稿功能的宿主拒绝带 `draftId` 的范围及 `labels:allocate` 权限。

适配器方法可同步或异步。事务回调拿到的对象应实现：

| 方法 | 约定 |
| --- | --- |
| `readRequest(principalId, requestId)` | 获取持久回执 `{ fingerprint, result }` |
| `saveRequest(principalId, requestId, fingerprint, result)` | 用主体及请求号设唯一键，在本事务写入 |
| `readItems(principal, { draftId? }, ids)` | 按访问权限查每件的当前字段、码、状态和 `printable` 标志；锁定到提交 |
| `recordPrints(principal, { draftId? }, selection)` | 写打印登记流水并增加每件计数，与回执一起提交 |
| `allocateDraft(principal, draftId, ids)` | 验证草稿权限及可分配状态，持久保留稳定的唯一单件码，返回对应项目；已有分配直接返回 |

`listItems` 应按范围和用户权限查出符合条件的项。每个返回项需有唯一 ID 和码、数字价格、打印次数、显示状态和 `printable`。仅草稿候选允许码为 `null`。代码复用和有效期由宿主管理，只有仍可打印的项目才应返回 `printable: true`。主体 ID 在宿主服务中全局唯一，多租户需纳入租户作用域；单件和回执都需受该作用域约束。

事务必须保证并发下只有一次写入。SQLite 示例用 `BEGIN IMMEDIATE`、单连接队列和唯一约束。其他数据库可使用事务锁或可串行化事务，遇到竞争需安全重试整个事务，并重新读取回执。若宿主调用跨服务记账，需共享幂等键和具备原子性的写入机制。

## 拆机件管理宿主：整机来件标签

整机是独立的 Parts 打印范围，不是已分配单件。工作台入口是同源 `?source=parts&intakeId=RX-1002`。嵌入宿主可同时传专用兼容占位 `unitId=__parts_whole_device__`，防止旧版工作台误查整个配件目录；新版只移除此保留占位，不允许与真实单件、订单或搜索叠加。有效范围挂载后，工作台给同源父窗口发送 `{ type: 'muchen-label-print:intake-ready', intakeId, labelVersion: 3 }`。宿主需要同时校验消息来源的 origin、窗口引用、版本号 3 和精确来件号；这条消息不是打印授权。

- 列表：Parts `GET /api/label-print/jobs?intakeId=RX-1002` 在许可下返回单一 `{ kind: 'device', id, code, model, spec, capacity, color, conditionMark, imei, serial, idLocked, prints, status }`，其中 `id`、`code` 必须等于原来的 RX 号。回收档案的成色、型号、可选规格、完整 IMEI、ID 锁状态和原来件号用于标签，没有价格或顾客信息。没有登记的成色、IMEI 和 ID 锁状态分别传 null，三个键不可省略。仅登记普通序列号时，`imei` 为 null 并通过 `serial` 传原值，打印为「序列号」而非 IMEI；旧服务可以省略 `serial`。整机实体标签顶部显示机型；Code 128 只编码完整 IMEI 或序列号，没有设备编号或其内容超出标签可读范围时省略一维码并提示；二维码只编码原始 RX 号，不含网址。容量、颜色使用两个独立字段，无值时标识未登记；成色和 ID 锁独立显示。整机纸张至少 40 × 40 mm；系统打印、DP26 蓝牙、iOS 分享图片使用同一布局，不提供会丢字段的微打 Excel。
- 登记：Parts `POST /api/label-print/confirm` 接受 `{ kind: 'device', requestId, intakeId, code }`。登记失败重试仍保留原请求号与正文，不重复发送打印；实际纸张输出需在实体设备验证。
- 此约定由 Parts 宿主实现，独立演示服务与统一管理平台入口不使用整机范围。旧配件的 `ids + codes` 接口及批量入口不变。
