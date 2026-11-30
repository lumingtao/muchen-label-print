# 工作台自动发布

打开面向 `main` 的 PR 或推送到 `main` 后，GitHub Actions 构建工作台，运行接口测试和 Chromium 打印回归。只有通过验证且仍是 `main` 最新提交的推送才会发布。手动运行工作流只做验证。

发布步骤通过 SSH 上传本次验证使用的 `dist`。服务器按提交建立版本目录，保留上一版使用的哈希资源并原子切换 `current`。切换后核对统一平台和拆件端两个入口返回的 HTML 和静态资源。任一检查失败时，服务器把 `current` 切回上一版，GitHub Actions 将本次发布标为失败。

## 服务器接线

- 在 GitHub 仓库配置变量 `LABEL_DEPLOY_TARGET`（`user@host`）、`LABEL_DEPLOY_KNOWN_HOSTS`（已核实的 SSH 主机公钥记录）和密钥 `LABEL_DEPLOY_KEY`（专用 SSH 私钥）。
- 用受限的 SSH 公钥强制执行 `publish-workbench.py`，同时在服务器端设置 `LABEL_DEPLOY_HOSTNAME` 为 HTTPS 站点域名。发布账号须可写 `/opt/muchen-label-print` 及其 `releases`，并可读当前版本。发布脚本由服务器管理员安装和更新。
- Nginx 将 `/label-workbench/` 和 `/parts/label-workbench/` 映射到同一份 `current/dist`。主机上的回归检查使用回环地址访问 HTTPS 虚拟主机。
