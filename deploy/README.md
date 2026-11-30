# 工作台自动发布

打开面向 `main` 的 PR 或推送到 `main` 后，GitHub Actions 构建工作台，运行接口测试和 Chromium 打印回归。只有通过验证且仍是 `main` 最新提交的推送才会发布。手动运行工作流只做验证。

发布步骤通过 HTTPS 上传本次验证使用的 `dist`。请求签名涵盖提交、压缩包摘要和时间戳。服务器拒绝过期请求和重复发布，按提交建立版本目录，保留上一版使用的哈希资源并原子切换 `current`。切换后核对统一平台和拆件端两个入口返回的 HTML 和静态资源。任一检查失败时，服务器把 `current` 切回上一版，GitHub Actions 将本次发布标为失败。

## 服务器接线

- 在 GitHub 仓库配置变量 `LABEL_DEPLOY_URL`（HTTPS 发布入口）和密钥 `LABEL_DEPLOY_KEY`（专用 Ed25519 签名私钥）。
- 由服务器管理员将 `publish-workbench.py` 安装为 `/usr/local/libexec/muchen-label-print-publish`，在 `/etc/muchen-label-print/allowed_signers` 配置 `github-actions ssh-ed25519 <公钥>`，并在 `/etc/muchen-label-print/publisher.env` 设置 `LABEL_DEPLOY_HOSTNAME` 为 HTTPS 站点域名。
- 安装并启动 `muchen-label-print-publisher.service`。服务账号须可写 `/opt/muchen-label-print` 及其 `releases`，并可读当前版本。将 `nginx-publisher.conf` 加入站点 HTTPS 配置。
- Nginx 将 `/label-workbench/` 和 `/parts/label-workbench/` 映射到同一份 `current/dist`。服务器在回环地址访问 HTTPS 虚拟主机核验发布结果。
