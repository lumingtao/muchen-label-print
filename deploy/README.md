# 手动发布标签打印工作台

GitHub Actions 对 `main` 的推送和 PR 运行构建、接口测试和 Chromium 打印回归。通过验证后，由管理员从任意一台有生产 SSH 权限的电脑主动发布。

在电脑上准备 Git、已登录的 GitHub CLI、Node.js 24、`zip` 和 OpenSSH。使用有生产发布权限的 SSH 账号，先核对服务器主机公钥。可以把目标配置为该电脑上的 SSH 别名。切换电脑时，为新电脑配置自己的 SSH 授权，即可使用同样的命令。

```sh
git clone https://github.com/lumingtao/muchen-label-print.git
cd muchen-label-print
bash deploy/deploy-workbench.sh admin@your-ssh-host peijian.muchen668.top
```

脚本拉取最新 `main` 并核对该提交的 GitHub 验证结果，在临时目录中构建该提交，再通过 SSH 上传。服务器创建版本目录，保留上一版的哈希资源并原子切换 `current`。切换后核对统一平台和拆件端返回的 HTML 和静态资源，失败时自动切回上一版。发布成功后，两个平台普通刷新即可加载新版。

服务器端的 `/usr/local/libexec/muchen-label-print-publish` 由管理员安装和维护，运行需要对 `/opt/muchen-label-print` 和 `releases` 的写权限。客户端使用 SSH 调用管理员账号有权执行的 `sudo -n` 发布命令。Nginx 的两个工作台入口共用 `current/dist`。
