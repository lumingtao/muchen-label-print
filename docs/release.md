# 许可证与发布说明

## 本项目源码

项目源码使用 [MIT](../LICENSE) 许可，署名为 GitHub 账号 `lumingtao`。迁入的共享标签打印源码由同一账号维护，首次迁移时逐文件比对过统一平台源码和拆机系统的同步副本。第三方 npm 依赖各自沿用其许可证。npm 清单保留 `private: true`，供本地打包和源码接入。

## 第三方依赖

下表按本次 npm 锁文件和已安装包核对。构建会生成 `dist/.vite/license.md`，独立服务在 `/third-party-notices.txt` 提供该文件。发布前应随实际分发物保留适用的版权和许可文本。

| 直接使用或相关依赖 | npm 许可 |
| --- | --- |
| React、React DOM、Ant Design、fflate、JsBarcode | MIT |
| core-js | MIT |
| lpapi-ble 1.8.261015、dz-canvas 1.0.261012、dz-barcode-base 1.0.1 | ISC 元数据 |
| Vite | MIT |
| TypeScript、Playwright | Apache-2.0 |
| Lightning CSS 构建依赖 | MPL-2.0 |

锁文件其余许可证为 MIT、ISC、Apache-2.0、MPL-2.0、BSD-3-Clause、0BSD。实用版本见 `package-lock.json`。三个设备相关 npm tarball 中均未找到单独的 ISC 正文和完整版权声明。直接依赖由 npm 安装，独立应用的构建会包含 SDK。公开分发应用构建前应向供应方获取可随分发物附带的文本，或使用许可证文件齐备且经设备回归的版本。SDK 的 npm 页面可查声明。[lpapi-ble](https://www.npmjs.com/package/lpapi-ble/v/1.8.261015) · [dz-canvas](https://www.npmjs.com/package/dz-canvas/v/1.0.261012) · [dz-barcode-base](https://www.npmjs.com/package/dz-barcode-base/v/1.0.1)

## 数据与构建物

- 新目录只有打印共享模块、通用接线和合成样例。没有复制客户、员工、订单、库存、旧库、图片、环境文件、部署配置和旧仓库 Git 历史。
- 令牌从运行环境注入，库文件、环境文件和本地测试产物已排除。文档中用于说明的域名、样例项目和码为演示用途。系统字体名、公有厂商文档、应用商店和 XML 命名空间仅用于渲染、帮助或格式兼容。
- 公开 GitHub 仓库发布源码、合成样例和依赖锁文件。`node_modules`、编译后的应用和打包归档不进入仓库。DP26 实机验收步骤见 [README](../README.md#dp26-实机验收)。
