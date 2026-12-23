# DevRelay 共享 MCP 运维

以下示例通过本机回环地址访问。团队共享时，在受信任的 HTTPS 入口转发到本机端口，将客户端地址改为实际服务 URL。安装 Skill 时可通过 --server-url 指定该地址。

- MCP 入口：[http://127.0.0.1:8787/mcp](http://127.0.0.1:8787/mcp)。
- 健康检查：[http://127.0.0.1:8787/health](http://127.0.0.1:8787/health)。
- 管理页面：[http://127.0.0.1:8787/admin](http://127.0.0.1:8787/admin)。
- Compose：/opt/devrelay/compose.yaml；数据目录：/opt/devrelay/data。

服务器是通用流程服务。每次请求携带目标项目的本地映射和个人 GitLab 凭据，服务器不保存项目策略副本，也不配置全局 GitLab Token。现有项目 Webhook 使用独立加密凭据，从准确流水线提交读取项目配置。

## 管理登录与设备白名单

维护人员通过 Compose 引用的私有 .env 文件注入独立 DEVRELAY_ADMIN_TOKEN，至少 32 字符，不能与旧共享 Token 相同，也不能填机器码。该凭据只交给管理员，不提交 Git，不下发到开发者项目。

新版客户端读取本机用户目录 .devrelay/device.json，自动生成 Ed25519 身份和 DR- 前缀的机器码；同一用户的多个项目共用。首次连接向 /device/request 提交公钥、设备名和系统信息，在 /admin 的设备白名单等待审批。管理员核对机器码后批准，默认 90 天，也可拒绝、禁用、修改有效期或重新批准。批准后客户端重连，无需复制 Token。机器码是公钥指纹，不是硬件序列号；设备私钥不能复制给其他机器或提交 Git。

/device/challenge 发放 60 秒有效的一次性随机挑战，签名绑定请求方法、路径、正文、项目上下文和个人 GitLab 凭据；申请不提交项目配置、GitLab Token 或私钥。授权记录持久化在 data/devices.json；挑战和管理会话重启后失效。管理员会话一小时有效，使用 HttpOnly/SameSite=Strict Cookie，同源校验保护写操作，登录与挑战分别限流。

新部署默认 DEVRELAY_TOKEN_AUTH_ENABLED=false，仅允许设备认证。为兼容已有客户端，升级迁移时可明确设置 true；管理页显示兼容认证开启，旧有效 Token 不受设备白名单控制。全部迁移后关闭该总开关。DEVRELAY_LEGACY_TOKEN_ENABLED=false 只关闭旧共享 Token；个人 Token 是否可用仍由总开关决定。兼容记录保存在 access-tokens.json，不因升级清空。

新版桥接默认 DEVRELAY_MCP_AUTH_MODE=device。如需兼容旧服务，开发者可在本地私密 .env 显式设 token 并使用已有 DEVRELAY_MCP_HTTP_TOKEN；日常设备接入只保留本人 GITLAB_TOKEN。后台授权不会扩大 GitLab 权限，不配置全局 GitLab 身份。

公司内网 HTTP 仅用于可信网络；跨不可信网络通过 TLS 反向代理访问。HTTPS 下管理员 Cookie 设置 Secure。设备授权与凭据均需受保护地备份，不打印、不提交 Git。

## 查看实际运行版本

管理页同时显示包版本、构建标识、源码完整提交、内容指纹、源码是否有未提交改动、部署时间、启动时间与 Node.js 版本。包版本包含预发布标识时显示候选版本，不代表已经人工审核合并。

构建/部署时设置以下公开元数据：

| 变量 | 含义 |
| --- | --- |
| DEVRELAY_BUILD_ID | 本次镜像/构建的唯一标识 |
| DEVRELAY_BUILD_COMMIT | 构建来源的完整源码提交 |
| DEVRELAY_BUILD_DIRTY | 是否包含未提交源码，true 或 false |
| DEVRELAY_BUILD_DIGEST | 纯净包 manifest 的 contentDigest |
| DEVRELAY_DEPLOYED_AT | 本次部署的 ISO 8601 时间 |

信息未提供时页面显示未提供，不用启动时间冒充部署时间。/health 仅公开包版本与构建标识；完整部署信息需管理员登录。实际镜像可用 docker compose images 或 docker inspect 核对，不打印容器私密环境。

## 升级与回退

升级前备份 Compose、私密环境、管理员环境、加密密钥和数据目录，限制备份权限；持久数据与加密密钥必须配对保留。镜像以已核对源码提交、包摘要和内容指纹的构建为准。安装候选须明确标识，不能将未合并的候选当成默认分支正式发布。

回退时恢复已核验的 Compose 备份与配套镜像，在部署目录执行 docker compose up -d --no-build --no-deps --wait mcp，检查健康与真实 MCP 握手。保留当前数据目录和私密环境，不清空设备和兼容 Token 记录，也不覆盖项目回调凭据。

升级验证包括健康、构建元数据、管理员认证、普通 Token 无管理权限、设备待审批/批准/到期/禁用与签名防重放、真实 MCP 初始化与项目知识读取，以及原回调数据可读取。Token 写入、管理会话与回调去重均按单进程运行；多副本部署需要共享状态和跨进程锁。

本地安装与云端工具副本应分别验证；本地升级和共享服务部署不等于治理 MR 已合并。客户端需重新连接以刷新工具定义。
