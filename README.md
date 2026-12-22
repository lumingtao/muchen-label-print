# muchen-label-print

独立标签打印工作台、React 组件和 Node HTTP API。用合成数据即可体验已有码或草稿码分配、打印和补打。目录内含前后端和 SQLite 示例适配器。

## 本地联调

日常业务联调从 [统一管理平台](http://127.0.0.1:5188/) 的「关联应用 → 标签打印」进入，拆机单的打标入口也使用同一套本地工作台构建。单件和批次的数据来自对应宿主。

## 组件样例

需要 Node.js 24 LTS 和 npm。在项目根目录执行：

```sh
npm ci && npm run demo
```

打开 [本机工作台](http://127.0.0.1:4173/)。应用构建后可单独用 `npm start` 启动。本机端口冲突时可执行 `PORT=4174 npm start`，随后访问对应端口。默认只监听回环地址，样例库位于 `local/labels.sqlite`。通过 `LABEL_DB` 指定持久化文件路径，或用 `LABEL_DB=:memory:` 运行一次性样例。

- 已有码示例用 `/?orderId=BATCH-01` 查一批，用 `/?unitId=sample-1` 查一件。点击列表中的名称或单件码切换预览。设置纸宽纸高和每件份数后，可用行内「打印」直接打印一件，或勾选若干件批量打印或导出。
- 蓝牙返回成功的件和已交给系统打印窗口的件会自动登记为「已提交打印」。遇到持续的登记故障时，通过「重试登记」发送原请求。核对纸面后可从原行补打。
- 「草稿打印」使用 `DRAFT-01`，先勾选项目分配码，再在同页打印。已有码与草稿各自查询和登记。分配结果、打印流水和请求回执存入 SQLite。
- 无打印机时，可选择系统打印并保存为 PDF，或下载微打 Excel。iOS 也可直接打开标签 PDF。

默认纸张为 40 × 30 mm，纸宽 30–54 mm、纸高 20–100 mm，每件 1–9 份。预览、系统打印、DP26 蓝牙和 iOS 分享共用标签布局及 Code 128 算法。打印登记按每件每次提交计数，多份仍计一次。

## 架构和接入

| 目录 | 责任 |
| --- | --- |
| `src/print` | 标签布局、条码、预览、打印配置、设备连接、iOS、微打 Excel、Bluefy |
| `src/workbench` | 打印选择、自动登记和 HTTP 客户端 |
| `server/api.mjs` | JSON 路由、认证与权限钩子、状态和码快照校验、幂等事务编排 |
| `demo` | 独立 React 页面、HTTP 服务、认证示例、合成数据及 SQLite 适配器 |

已分配单件的查询与登记，以及草稿分配与登记，使用独立的 HTTP 路径。状态、访问范围与码分配规则由宿主定义。详见 [HTTP API 和适配器契约](docs/api.md) 及 [新旧接线对照](docs/migration.md)。

### 接入 React

在源仓库运行 `npm pack` 后，在宿主安装生成的 `muchen-label-print-0.1.0.tgz`。支持 React 19 + Ant Design 6 的客户端构建，宿主负责加载组件及样式。也可将 `src` 纳入宿主仓库，使用支持 CSS `?inline` 的 Vite 工程直接导入 `src/index.ts` 和 `src/print/label-print.css`。

```tsx
import { App } from 'antd'
import { createLabelHttpClient, LabelPrintFeature } from 'muchen-label-print'
import 'muchen-label-print/styles.css'

const api = createLabelHttpClient() // 同源会话 Cookie，服务端验证用户
export function OrderLabels({ orderId }: { orderId: string }) {
  return <App><LabelPrintFeature api={api} scope={{ orderId }} /></App>
}
```

如宿主已有打印弹窗，可使用 `LabelPrintPanel`、`BatchLabelPrintDrawer`、`useLabelPrint` 或 `UnitLabel`。运行时需在浏览器中挂载。`createLabelHttpClient` 默认访问同源的 `/api/label-print` 并携带同源 Cookie。自定义前缀用 `base`，令牌等请求头用 `headers` 回调。跨源部署需要宿主配置 CORS，默认客户端只携带同源 Cookie。也可自行实现 `LabelPrintApi`，提供 `list(scope)` 和 `confirm(request)`。此处 `confirm` 是工作台自动调用的登记接口。

草稿先用 `listDraft` 查询候选项目，再用 `allocateDraft` 分配单件码。工作台的 `list` 返回已有单件码的草稿项目，`confirm` 接到 `confirmDraft`。完整示例见 [demo/app.tsx](demo/app.tsx)。自建界面使用 `useLabelPrint().open(labels)` 时，返回的码可用于自动登记，打开微打 PDF 返回空数组，不作为打印回执。

### 独立部署和权限

`npm ci && npm run build` 后，用 `npm start` 同源提供静态应用与 API。示例访问令牌只适用于演示。可通过服务运行环境注入长度至少 24 字符的 `LABEL_OPERATOR_TOKEN`（可打印和分配）或 `LABEL_VIEWER_TOKEN`（能识别身份但无打印权限）。示例前端把用户输入的令牌留在当前页面内存中，打开 Bluefy 或重新加载时需要重新输入。实际系统应接入自己的会话与权限，并在数据适配器中按用户、租户及单件访问范围约束查询和写入。

远端部署在可信 HTTPS 反向代理后启动，设置 `LABEL_PUBLIC_ORIGIN` 为浏览器访问的完整源，例如 `https://labels.example.com`。设置 `PORT` 和 `HOST` 为代理可访问的地址，默认 `127.0.0.1:4173`。证书须在实际访问设备上受信任；手机访问电脑的局域网 IP 需要 HTTPS。同源部署应保持 `bluetooth`、`web-share` 权限策略可用。把 `LABEL_DB` 指向可写的持久卷，SQLite 示例优先单实例部署。应用实时接入生产数据时，用宿主的认证和数据库适配器替换样例实现。

### 拆机配件管理

构建产物使用相对资源路径。可在与拆件站点相同的可信 HTTPS 源，把本仓库的 `dist/` 独立发布到 `/parts/label-workbench/`。拆件入口通过 `source=parts` 和 `unitId` 或 `orderId` 选择范围。工作台从上一级路径调用拆件会话与 `api/label-print`，复用同源员工 Cookie，并在需要时刷新或引导到拆件登录页。这个入口依赖真实拆件 API，演示配置及样例数据库由独立演示入口提供。

如果打印任务已发出而登记失败，工作台保留原编号、单件和码快照。拆件模式在同一窗口刷新或完成重新登录后仍可使用「重试登记」。重试只发送登记请求。账号切换时需要恢复原员工账号。

## 浏览器与设备

| 路径 | 使用方式 |
| --- | --- |
| DP26 网页蓝牙 | 优先用支持 Web Bluetooth 的桌面或 Android Chrome，在受信任 HTTPS 或本机回环地址点击「连接 DP26」。设备已授权时，支持 `getDevices()` 的浏览器可尝试重连。失败后手动重选。 |
| 系统打印 | 先安装打印机驱动和纸型。允许弹出窗口，选 DP26 队列，比例 100%，关闭页眉页脚，使用与预览相同的纸型。 |
| iOS 微打 | 在工作台选择「iOS 微打 PDF」，点行内「打印／补打」或底部打印按钮，直接在新标签页打开 PDF。用浏览器 PDF 页的分享菜单尝试选「微打」，再到微打首页点「打印 PDF」并选择文件。PDF 已逐页包含份数；在微打核对纸型，份数填 1。 |
| 微打 Excel | 可批量下载。在微打开表后将 Code 128 绑定到「物料码」列，按实际纸卷配置版面。单件码为文本，可保留前导零。Excel 文件只包含字段，份数和纸型在微打里设置。 |
| Bluefy | 在 iOS 中用「用 Bluefy 打印」打开同一个工作台地址，再选择支持的蓝牙设备。Bluefy 的授权和登录视其浏览器会话而定。 |

浏览器是否开放蓝牙、是否支持文件分享及已授权设备枚举取决于浏览器、系统和授权。Chrome 桌面和 Android 也应以实际设备检测为准。参考 [MDN Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)、[MDN Web Share](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share)。

### DP26 实机验收

1. 按 [DP26 用户手册](https://detonger.com/userManual/DP26%20%E7%94%A8%E6%88%B7%E6%89%8B%E5%86%8C.pdf) 装纸、调挡板和走纸定位，确认热敏面与纸型。透明标签按耗材要求在微打使用黑标纸。
2. 在目标电脑和 Android 设备配对，试打默认纸型和店内最窄纸型，验证多份、长字符、中文和条码位置。用店内扫码枪与手机核对前导零及完整码值。
3. 验证断开、刷新、离开页面再返回、关机后重连及被其他设备占用时的反馈。每种场景都试手动重选。
4. 进行至少三件的蓝牙批量打印，中途断纸或断电。检查已发送件自动登记、剩余件可继续打印，并实测纸面结果。
5. 验证系统打印驱动的纸型和分页、iOS Safari 真实分享目标、微打导入 Excel 后的列映射、Bluefy 唤起和配对。分别打样并读取条码。
6. 让登记响应丢失，验证自动重试只记录一次，并且设备只收到一次打印任务。

这些实机项目需要 DP26、相应纸卷、扫码设备和 iOS/Android 环境。本次自动验收使用浏览器替身测试系统打印弹窗、蓝牙 SDK 返回及 iOS 文件分享。

### 已知限制

- 单次列表和登记最多 50 件，可按批次、单件或搜索缩小范围。API 兼容 6–14 位数字单件码。
- 「已提交打印」表示设备接受发送或浏览器已调用系统打印。浏览器无法识别系统打印对话框里取消、实际出纸或微打 App 的结果。打开、保存或分享 PDF 以及 Excel 下载仅传递标签文件，列表状态维持原值。
- 已授权 DP26 重连沿用固定版本 SDK 的设备缓存行为，升级 SDK 后需复验。系统驱动和微打模板的物理尺寸仍由设备端设置。

## 检验与发布

```sh
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

API 测试覆盖状态、权限、码快照、事务、并发重试、重启后幂等和草稿码。浏览器测试启动隔离的独立服务并使用合成数据。

源码以 [MIT](LICENSE) 发布。npm 清单保留 `private: true`，可用 `npm pack` 生成供内部接入的包。公开仓库提供源码和依赖锁文件。设备 SDK、构建产物及实机验收说明见 [许可证与发布说明](docs/release.md)。

实验分支接入说明：[标签打印活动实验](docs/print-activity-experiment.md)。

### iOS PDF 文档打开

- 具名 PDF 在本机浏览器的工作台 `assets/` 子范围内提供；两条独立工作台别名分别注册，确保静态发布包带上 Vite 生成的 worker 资产。原 JS/CSS 和 API 路径不由它代理。PDF 不上传，随机访问路径只在当前浏览器内存短期有效（最长 5 分钟，内存被回收可更早失效），不能当永久可分享链接。
- 浏览器不支持具名本机文档时，仍尝试在新标签页打开真实 PDF，原工作台提供按机型和时间命名的「保存 PDF」。若阻止弹出新标签页，原工作台可以重试或保存 PDF。在 Safari 找不到微打时，可保存至「文件」，再由微打导入；浏览器不替用户选择 App，也不能确认实体出纸。
- 一次点击只开一份；如遇多纸型，第一份直接打开，其余在原工作台按纸型分别打开或保存。已选本次份数计入 PDF 页数。
