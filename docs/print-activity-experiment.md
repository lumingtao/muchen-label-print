# 标签打印活动实验

参考 [Odoo 19 的 Chatter](https://www.odoo.com/documentation/19.0/applications/productivity/discuss/chatter.html)：把关键业务动作作为可追溯的系统记录。打印工作台不是客户、订单或用户的归属系统，因此不另建账号、讨论群、站内信或邮件。已有实际业务接入的宿主继续负责单据权限和消息收件人。

## 本地预览

用 Node.js 24，在本实验分支的项目根目录执行：

```sh
npm ci && npm run build
LABEL_ACTIVITY_EXPERIMENT=1 LABEL_DB=:memory: npm start
```

打开 [合成标签](http://127.0.0.1:4173/?unitId=sample-1)。页面出现「打印活动 · 实验」：

1. 打印一件示例标签。没有打印机时可选系统打印并保存为 PDF；自动测试使用替身，不会实打。
2. 原有的登记动作成功后，活动区出现「标签已提交并登记 · 1 件」，刷新仍可看到。
3. 若登记响应丢失，工作台重试原请求；活动只记录一次。新的补打使用新请求，可以有新的活动。
4. 点开草稿入口，分配码本身不记为打印；草稿标签成功登记才会出现活动。Excel 下载与 iOS 分享也不记为打印。

活动只表示**标签已提交且服务端已登记**，不能证明出纸或识别系统打印对话框取消。演示仅在启用标志、没有访问令牌且监听本机回环地址时生效。默认关闭；带真实数据的宿主仍使用自己的权限和持久化。

## 可选宿主接入

Node 宿主可给现有打印事务对象增加 `appendPrintActivity(principal, event)`，无须改打印 UI 或增加第二套登录。只收到 `{ type: 'label.print_registered', requestId, count }`；不含条码、价格、设备名称和任意客户文字。身份由服务端认证逻辑传入，不能由浏览器伪造。若要关联具体单据，可在同一事务中以作用域内的主体和请求号从实际打印流水反查；不要把跨单据的批次广播给任一订单的所有关注者。

该回调只用于在原事务中写活动或待投递记录，不在回调内调用外部服务。失败时回滚登记，保留原工作台的「重试登记」处理，不再次触发打印。已有历史打印回执不会补发活动。

如需在相同 API 提供个人活动视图，可额外配置 `listPrintActivity(principal)`。它必须只返回该主体有权看的记录、最新优先；`GET /api/label-print/activity` 使用原有认证和 `labels:print` 权限，最多返回最近 10 条，响应只包含数量与时间。未配置时返回 404。需要显示单据或团队活动，应在宿主页面用宿主自己的单据权限校验；本实验未改造其他语言的宿主服务。

```sh
npm test
npm run build
npm run test:e2e -- --grep 'lost registration response'
```
