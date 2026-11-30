# 工作台自动发布

GitHub Actions 在面向 `main` 的 PR 和推送上运行构建、接口测试和 Chromium 打印回归。验证通过的 `main` 推送会上传与提交绑定的 AES-256-GCM 加密构建包，有效期 90 天。手动运行工作流只验证。

发布机通过 GitHub CLI 每分钟核对 `main` 的最新提交及其成功的推送工作流，下载并解密对应的构建包，通过专用 SSH 账号发送给服务器。发布机离线时等待其恢复，重新在线后发布届时仍是最新且验证通过的提交。较旧的提交可以通过代码回退后重新推送到 `main` 来发布。

服务器按提交建立版本目录，保留上一版使用的哈希资源并原子切换 `current`。切换后核对统一平台和拆件端返回的 HTML 和静态资源。任一检查失败时，服务器把 `current` 切回上一版，发布机会在下一次检查时重试。

## 接线

- 在 GitHub 仓库的 Actions secrets 配置 `LABEL_ARTIFACT_KEY`，值为 32 字节随机密钥的十六进制表示。
- 发布机须能访问 GitHub 和生产 SSH，并已登录 GitHub CLI。将 `relay-workbench.sh`、`release-archive.mjs` 及权限为 0600 的 `artifact-key`、`deploy-key` 和 `known_hosts` 放在同一目录。分别配置 `LABEL_SSH_TARGET`、`LABEL_GH`、`LABEL_NODE`。在当前 Mac 上，LaunchAgent `top.muchen668.label-workbench-publisher` 在登录后启动，每分钟运行一次，状态和日志位于 `~/Library/Application Support/MuchenLabelPublisher/`。
- 由服务器管理员安装 `publish-workbench.py`。为专用 SSH 公钥启用 `restrict` 和强制命令，设置 `LABEL_DEPLOY_HOSTNAME` 为生产 HTTPS 域名，再执行此脚本。该账号须可写 `/opt/muchen-label-print` 和其 `releases`，并可读当前版本。
- Nginx 将 `/label-workbench/` 和 `/parts/label-workbench/` 映射到同一份 `current/dist`。服务器在回环地址访问 HTTPS 虚拟主机核验发布结果。
