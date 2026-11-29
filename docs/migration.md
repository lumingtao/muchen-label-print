# 迁移依赖与接线

```text
旧系统
批次/单件 LabelTools、单件弹窗、拆件草稿、独立工作台
  → 业务字段转换 → 共享打印包
  → StaffGate / act / staffAPI → 员工权限、拆机状态和原库存
  → 草稿 prepareTearLabel / confirmTearLabels
  → 已有码 print / label-print/confirm → SQLite 业务状态和幂等表

新项目
React 工作台 / 嵌入式组件 → 布局、条码、预览和设备路径
React HTTP 客户端 → Node HTTP API → 宿主认证和标签存储适配器
  → 已分配单件查询 / 自动登记打印
  → 草稿候选查询 / 码分配 / 自动登记草稿打印
示例 SQLite 适配器 → 合成标签、码分配、出标流水和请求去重
```

| 旧入口 | 新入口 | 差异 |
| --- | --- | --- |
| 配件打印页的单件、拆机批次和入库批次 | `unitId` 或 `orderId` 过滤的工作台 | 宿主适配器按自己的单件和批次关系查询 |
| 单件弹窗 `PartsLabelPrintPanel` 和批次 `BatchLabelPrintDrawer` | 独立导出的 Panel、Drawer、Hook 或完整工作台 | 宿主选用组件，提供字段和 API |
| `StandaloneLabels` 内的员工会话和查询 | HTTP 客户端注入身份，服务端逐次授权 | 读写均核验权限，宿主按用户隔离数据 |
| `prepareTearLabel` 根据拆件模型、配件和库存分配码 | 草稿适配器按宿主草稿及项目 ID 分配 | 示例只使用合成草稿，开发者接入自己的业务校验 |
| `confirmTearLabels` 写回已打印配件集合 | 独立草稿登记接口 | 使用草稿范围、当前状态、码快照及打印登记流水 |
| `print` 动作或独立确认接口 | 已有码打印登记接口 | 要求码快照，按用户和请求号持久化去重 |
| 工具面板里的 DP26、系统打印、iOS 分享、微打 Excel、Bluefy | 同一套迁移后的渲染和设备代码 | 浏览器自动登记已交给系统打印或设备已接受的任务 |

上游统一平台的共享包与拆机仓库副本在迁移时逐文件比对一致。纸型、布局、Code 128 画法、DP26 连接/已授权设备重连、系统打印分页、iOS PNG 和 Excel 文本单元格沿用该共享实现。原项目独立工作台的公开字段及已有码 HTTP 路径沿用，原后端业务仅用于比对。
