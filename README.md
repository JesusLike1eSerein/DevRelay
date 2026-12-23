# DevRelay

面向 GitLab 的 AI 研发流程工具。让 Codex 等 MCP 客户端按项目规则读取已审核知识、检查设计审批、运行自测，并将交付证据关联到具体提交。

## 快速开始

需要 Node.js 22.12 及以上版本、npm 和 Git。在终端运行以下命令安装 CLI 并查看帮助。

~~~sh
npm install -g "git+https://github.com/JesusLike1eSerein/DevRelay.git#main"
devrelay --help
~~~

源码托管在 GitHub。业务项目的议题、知识、合并请求和流水线仍使用团队自己的 GitLab。新项目使用 .devrelay 目录、devrelay_ 前缀的 MCP 工具和 DEVRELAY_ 前缀的环境变量。客户端、服务端和导出的 CI 脚本需配套使用。示例中的 gitlab.example.com 和 localhost 地址请按部署情况替换。

## 文档与版本

0.6.0 新增：节点默认全开且可关闭、main 交测 + GitLab Release 发布、beta 轮次/提交标识，以及自定义知识模板/提示词。配置和迁移见 [模块化流程说明](distribution/modular-workflow-guide.md)；以下旧分支示例按所选发布模式使用。

工作流 v2 的操作和决策依据见以下文档。

- [任务分级的设计依据与原始资料](distribution/solution-guide.md#任务分级的设计依据)。对照 DORA 研究、Rust 与 React 提案规范、Google 工程实践和 GOV.UK 原型指南，说明哪些步骤可以精简、哪些证据需要保留。
- [完整方案说明](<docs/DevRelay 完整方案说明.md>)（[Word](<docs/DevRelay 完整方案说明.docx>)）：目标、角色、架构、11 个节点、发布模式、知识体系与运维边界。
- [安装与使用说明](<docs/DevRelay 安装与使用说明.md>)（[Word](<docs/DevRelay 安装与使用说明.docx>)）：安装配置、文件模板、日常开发、自测、QA、经理发版、升级与排障。

两份文档整合当前完整流程；下方旧版分项说明作为补充，操作时以本项目 flow.json 的模式和开关为准。

首次接入：`devrelay init --project <项目根目录>`；已有配置：`devrelay configure --config <配置.json>`；缺项检查：`devrelay validate --config <配置.json>`。详见 [字段填写与安装引导](distribution/configuration-guide.md)。

基于 GitLab 的 AI 开发流程服务，当前候选版本 **0.6.0-rc.7**。连接议题、项目知识、设计审批、自测、代码 MR、CI 构建与测试交付，代码仓和知识仓由每个项目自行配置，不依赖 Trellis 或具体业务项目。

[下载与升级 CLI](downloads/README.md) 提供 Git 和本地包两种安装方式。使用同一安装目录的 devrelay --version 查看包版本、源码提交和内容指纹。sourceCommit 是生成清单时的源码提交，可能早于发布标签或合并提交。核对所选版本的 distribution/manifest.json 时，以 contentDigest 比对安装内容。

完整第二版接入请优先使用 [devrelay 安装说明](distribution/README.md)；统一知识格式见 [知识规范与模板](templates/knowledge/README.md)。下文保留第一版工作流入口，第二版以 flow.json 和 AI-ENTRY 为准。

已有 CI/CD 可使用 existing-ci 模式，仅增加研发流程检查点，详见 [已有 CI 接入](distribution/existing-ci-guide.md)。

工作流 v2 支持独立原型和可选的[任务分级](distribution/modular-workflow-guide.md#原型与任务分级)。在项目授权范围内，低风险修复可用自动验证计划替代完整设计审批。

## 第一版工作流程

1. 检查议题的分诊、需求、开发人、预计日期、验收标准、测试负责人及环境。
2. 加载知识仓已审核分支的知识、约束和 Skill，固定读取版本 SHA。
3. 生成测试准备单和开发设计，提交知识仓 MR；项目经理人工合并后才能通过开发门禁。当前测试派单明确跳过。
4. 开发并执行真实自测，梳理知识与 Skill，再保存绑定代码 SHA 的自测记录。
5. 代码 MR 关联各议题的范围、验收项、设计和自测；CI 检查证据并执行测试、编译和镜像构建。
6. 人工合并后，成功的目标分支流水线触发局部变更记录；全部相关 MR 就绪后，生成冻结版本的议题汇总交测单。

一个议题可以拆成多个 MR，一个 MR 可以关联多个议题。服务不自动合并 MR、不把 CI 成功当成人工测试通过，也不自动关闭议题。知识候选经过人工合并后才生效。

## 架构

```text
AI 客户端
  → 项目内 .devrelay/remote-client.mjs
  → 每次读取本地 project.json 和私密 .env
  → 共享 HTTP MCP
  → 使用当前用户 GitLab 令牌访问对应仓库
```

**服务器不需要项目配置副本，也不配置全局 GitLab Token。** 不同项目和用户共享服务，配置与凭据按请求隔离。无人值守回调使用独立项目集成，并从流水线提交内的 .devrelay/project.json 读取配置。

详见 [共享服务与本地配置](./共享服务与本地配置.md)。

## 开发与验证

需要 Node.js >=22.12；容器部署需要 Docker Compose。

```sh
npm ci
npm run check
npm test
```

自动测试覆盖协议、流程门禁、知识读取、交付汇总、项目与个人 Skill 安装、本地桥接、用户隔离及加密回调。测试不需要真实 GitLab 凭据或本机验收产物。

## 接入项目

无需依赖历史聊天：新会话先阅读本仓 AGENTS.md 或调用仓内 [devrelay-install Skill](./.agents/skills/devrelay-install/SKILL.md)。要让其他项目的新会话也能发现该能力，先安装到个人技能目录：

```sh
node scripts/install-skill.mjs
node scripts/install-skill.mjs --apply
```

默认预览，--apply 才写入 ~/.codex/skills/devrelay-install（支持 CODEX_HOME 或 --skills-root），已有 Skill 拒绝覆盖。安装记录只包含在线仓库地址和服务 URL，没有个人源码路径或凭据。Skill 每次为新项目安装时，从 [在线仓库](https://github.com/JesusLike1eSerein/DevRelay.git) 默认分支重新获取安装文件并记录 SHA。其他电脑先检出本仓，再运行此命令。重新加载技能或启动新会话后，可以说：

> 使用 $devrelay-install，给当前项目接入 DevRelay；优先复用已有知识仓和技能，保持原来的文档、约束格式。

详细操作与兼容已有治理的规则都保存在 Skill 中，普通项目安装命令如下。

1. 复制 examples/project.example.json，填写代码仓、议题仓、知识仓、知识目录和项目经理账号。
2. 从本仓运行安装脚本。默认预览，加 --apply 才落盘：

```sh
node scripts/install-project.mjs --project-root /path/to/project --config /path/to/project-mapping.json --server-url https://mcp.example.com/mcp
node scripts/install-project.mjs --project-root /path/to/project --config /path/to/project-mapping.json --server-url https://mcp.example.com/mcp --apply
```

脚本生成项目 .devrelay 配置、AI 入口、无 npm 依赖的桥接文件、凭据示例，并追加 AGENTS.md 入口及 .codex/config.toml 注册。已有文件不会覆盖。

3. 在该项目被忽略的 .devrelay/.env 中配置自己的 GITLAB_TOKEN。共享模式的首次连接自动申请设备白名单，管理员批准后重连。GitLab 账号需要相应仓库权限，创建议题、分支和 MR 需要 api scope。不要把令牌写进 JSON、议题、MR 或可提交文件。
4. 重新加载 AI 客户端 MCP，先调用 devrelay_project_context 和 devrelay_load_project_knowledge，确认映射和知识 SHA。
5. 保护代码仓和知识仓默认分支，设置人工审核及流水线成功后才能合并。按项目技术栈配置实际测试和构建。

examples/demo-app.project.json 是示例映射；examples/codex.mcp.toml 提供手工注册示例。样例地址需要按实际项目替换。

## 部署共享服务

将 examples/server.env.example 复制为服务器私密 .env，配置：

- DEVRELAY_ADMIN_TOKEN：独立管理员登录凭据，至少 32 字符，不能与旧共享 Token 相同。
- DEVRELAY_TOKEN_AUTH_ENABLED：新部署默认关闭 Token 认证；迁移旧客户端时显式设 true。
- DEVRELAY_MCP_HTTP_TOKEN：旧共享接入令牌，仅用于明确启用的兼容模式。
- DEVRELAY_LEGACY_TOKEN_ENABLED：设为 false 关闭旧共享入口，迁移现有客户端后再关闭。
- DEVRELAY_GITLAB_ALLOWED_ORIGINS：允许接入的 GitLab 主机，多个用逗号分隔。
- DEVRELAY_PUBLIC_URL：GitLab 能访问的服务公共 URL。
- DEVRELAY_INTEGRATION_KEY：32 字节十六进制回调加密密钥。

生成加密密钥：

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

配置完成后执行：

```sh
docker compose up -d --build
```

根 compose.yaml 默认只监听服务器本机 8787，需要通过可信反向代理提供访问。MCP 入口为 /mcp，健康检查为 /health，管理页为 /admin。客户端首次连接自动提交机器码申请，管理员核对后批准设备白名单，可设有效期、拒绝或禁用。机器码是公钥指纹，认证使用本机私钥签名与一次性挑战，无需用户填写 MCP Token；DEVRELAY_ADMIN_TOKEN 仍只用于管理员登录。页面保留当前包版本、构建标识、源码提交和部署时间。数据卷保存设备申请、公钥和授权、兼容 Token 记录及加密回调凭据，必须与加密密钥一起备份；不保存项目策略副本。GitLab API 凭据由个人请求或项目回调集成提供。

跨不可信网络使用 TLS。共享服务的部署与运维见 [deploy/server](./deploy/server/README.md)。

## CI 与自动交接

- scripts/export-ci-gate.mjs 导出八个无 SDK 依赖的 CI 门禁模块。
- templates/gitlab-ci-gate.yml 提供接入片段，需要合并到项目自己的 CI。
- CI 生成 devrelay-review.json、JUnit 测试报告及 devrelay-artifacts.json。产物清单必须绑定实际提交 SHA 和不可变镜像 digest；OCI 归档校验值与镜像 digest 分开记录。
- 先提交代码仓 .devrelay/project.json，再由具备 Webhook 管理权限的账号调用 devrelay_configure_webhook，预览后以 preview=false 注册项目 Pipeline Hook。
- 回调只生成本次合并的局部记录；正式交测使用 devrelay_create_issue_delivery，明确全部 MR、交付编号及最终构建 SHA。

镜像标签 main/latest 不能代替不可变摘要。实际测试和构建由 GitLab Runner 执行，MCP 核对证据并生成交付记录。

## 独立本地模式

调试时仍可使用完整 stdio 服务：准备本机私密凭据和项目配置，通过 DEVRELAY_CONFIG 指定配置文件，再运行 npm start。访问诊断可运行：

```sh
node src/cli.mjs doctor --config /path/to/project.json
```

doctor 只检查访问能力，不创建议题、分支、MR 或评论。新知识仓需要先初始化默认分支。

## 文档与入库范围

- [共享服务、本地配置及用户隔离](./共享服务与本地配置.md)
- [设计审核与开发门禁](./设计审核与开发门禁.md)
- [多议题、多 MR 关联和分批交付](./多对多关联与交付.md)
- [早期试用说明与历史记录](./试用说明.md)


MCP 不能物理禁止 AI 直接编辑本地文件，团队仍需保护 GitLab 分支、审核人配置和 CI 文件。当前去重锁覆盖单进程，多副本部署还需共享锁。


## 完整云端流程候选

已提供可选第二版：议题自动推进、正常对话开发、多文件知识更新、代码 MR 人工审核合入可配置测试分支、CI/CD 部署和交测文档、人工 QA、项目经理 main 合并、正式版本及差异。详见 [全流程接入与发布](./全流程接入与发布.md)。第二版不自动合并主分支；当前候选不会改变未启用它的旧项目。

快速接入：node scripts/install-project.mjs --full-flow --project-root <项目> --settings <公开配置.json> --apply --cloud。字段模板在 examples/full-flow.settings.json。


## 新项目使用 devrelay

下载纯净 CLI 包后运行 `devrelay init`、`devrelay install --config devrelay.config.json` 和 `devrelay doctor --project <项目目录>`。详见 [下载入口](downloads/README.md) 和 [CLI 使用说明](distribution/README.md)。安装器不推送、不合并；接入及功能代码的 MR 目标为 develop，main 保留经理发布审核。

议题用例闭环（rc.7）：新项目 requireIssueCases=true，安装生成 issue-template.md 和 self-test-rules.md。自然语言用例在设计中通过 casePlans 逐条回应并固定可执行预期；AI 自动准备运行配方及脚本，再启动功能分支 devrelay-self-test 作业，真实执行 HTTP/脚本并记录结果。交付从 GitLab 成功作业读取精确版本产物、重新比较预期，同时保存 self-test.md 与逐轮 results.json，并在代码 MR 附报告链接。失败/受阻/未执行不能交付，普通续聊照常。模拟项只能满足设计批准的模拟范围。旧凭证保留历史追溯；升级项目当前交付需新用例计划。selfTestImage 需包含 Node.js 22 及项目所需运行时，配方由当前 AI 按真实技术栈准备；页面测试须项目可运行的浏览器脚本，不冒充已实现通用视觉测试。
