---
name: devrelay-install
description: 为新项目安装或升级 DevRelay 完整研发流程，使用纯净安装包和项目配置接入 MCP、中央知识库及 GitLab CI/CD。用于一键安装 .devrelay、项目接入或接入故障修复；日常功能开发按目标项目 AI-ENTRY 执行。
---

# 安装或升级 DevRelay

目标：用户填写项目配置后运行一键入口，新会话从 AGENTS.md 找到流程。开发使用用户自己的 AI；项目映射和个人凭据留在本项目，支持独立中央知识仓及项目组下的多个子项目。

## 当前流程与分支规则

默认接入 workflowVersion=2：议题校验 → 查知识与约束 → 设计 MR 人工审核 → 对话式分步开发与自测 → 知识 MR 人工审核 → 代码 MR 人工审核合入 develop → 云端部署交测 → 人工验收 → 项目经理统一发起发布批次、冻结代码并分配版本 → 经理审核发布到 main → 版本及差异记录。

- 功能代码和流程接入修改均经 MR 审核进入 develop。禁止直接推送 main、AI 代点批准/合并或开启自动合并；autoMergeTesting=false。测试通过不自动创建发布 MR，经理通过 devrelay-release-batch 统一发起发布批次；同批次重试复用版本、新批次动态分配下一版本。main 只用于测试通过后的经理发布审核。用户明确指定其他分支时保留其选择，但测试分支与发布分支必须不同。
- 升级保留当前 flow.json 的节点开关；全部关闭时不得启动远端流程或自动提交。codeReview 关闭时不自动提交推送或创建代码 MR。提交前同步远端主分支和目标分支，先在本地合并并重新验证；发现冲突立即停下询问用户，由用户选择人工处理或授权 AI，不自动解决。
- 普通续聊不重走审批；测试退回继续原议题，修改后重新自测、核对知识和交付版本。
- 安装不触发功能开发或人工验收，不为验证安装创建业务议题。

## 安装入口与版本来源

先读 [项目接入手册](references/project-onboarding.md)。安装源以 https://github.com/JesusLike1eSerein/DevRelay.git 的远端默认分支为准。每次安装或升级先用 git ls-remote --symref 查询 HEAD，记录分支名和完整提交 SHA。使用现有 Git 认证，以 git+仓库URL#完整SHA 安装 CLI。通过该安装目录的 devrelay --version 核对包版本、源码提交和内容指纹，再执行项目预览与安装。包清单中的源码提交可能早于打包提交，需比对所选提交中 distribution/manifest.json 的内容指纹。不要直接复用 PATH 里的旧 CLI 或其他项目的 .devrelay。

用户明确指定标签、候选分支或离线包时单独标明来源，核对相应提交或 SHA256。默认分支不可用时报告原因，不自行回退到历史标签、本地源码或缓存。源码安装须在新的临时目录核对 remote、HEAD、package.json 和安装入口，再读该检出的 AGENTS.md、同名 Skill 和接入手册。使用 devrelay init 生成配置，按项目现状填写 devrelay.config.json，再运行 devrelay install --config devrelay.config.json --preview 和正式安装。

个人 references/local-installation.json 仅是 sourceRepository、serverUrl 提示，不是最新版本证明或固定项目映射。不默认连接未验证版本的共享服务。

## 配置与兼容

先检查目标项目 AGENTS.md、Git 状态、既有 .devrelay、.codex/config.toml、CI 和知识工具，保护未提交修改。能从 Git remote 或现有配置推导的信息直接使用，剩余关键缺项集中询问。

- 当前权威配置为 .devrelay/flow.json，显式填写 integrationBranch=develop、releaseBranch=main；不能用旧 project.json 或 workflow-policy.json 覆盖分支规则，缺字段不能回退到默认分支。
- 已有 CI/CD 使用 existing-ci，仅按原生作业名配置 handoff/publish 检查点；保留项目构建、部署和服务版本规则。无须根目录 Dockerfile、统一 test 作业或部署主机参数。详见 distribution/existing-ci-guide.md；旧 runner-docker 参数只适用于单容器模式。
- 填写知识仓及 knowledgePath、项目经理、测试负责人、测试命令和 JUnit 路径、部署方式。生态项目可共用一个知识仓，使用项目目录隔离。knowledgeReadPaths 显式配置 shared 或关联项目根，仅授予读取；知识写入仍限 knowledgePath。新安装提供 knowledge-templates/README.md 及统一模板：项目 index、semantics、constraints、capabilities、relations，功能/接口/决策按需分文件。设计按入口及依赖链接读取有效知识，追加读取同样核验生效状态；迁移旧路径使用兼容映射保留原文和历史摘要。
- 个人 GitLab Token 只放目标项目忽略的 .devrelay/.env 或明确提供的环境变量；不打印、提交或打入安装包，不借用其他项目凭据。
- 保留已有知识权威、Skill、原生 JSON/schema/契约格式和锁定版本，不为接入搬迁知识或升级依赖。
- 本地服务与共享服务是两种执行方式。共享服务须验证真实工具版本及分支配置；本地运行时使用已安装的独立运行目录，不绑定临时解压目录或某人的源码目录。

## 执行与验证

先预览，再按用户安装授权应用；配置和客户端入口由安装器生成。遇到已有托管文件被修改时比较差异并保留定制，不删除 .devrelay 后重装。

新项目默认使用 full-flow；只有用户明确要求保留旧流程时才选择兼容方式。GitLab 云端初始化按配置启用，需要相应管理权限。已有 CI、Runner、Dockerfile、JUnit 和部署适配器按真实技术栈接入；没有环境时明确交付到哪一步，不能关闭门禁冒充完整部署。运行时在目标项目盘，同指纹重复安装复用，npm ci 使用项目盘临时缓存并在结束时清理；不把服务或缓存固定写入 C 盘。全局 npm 的 prefix/cache 由安装命令指定到用户工具盘，不全局改用户配置；旧运行时可能被会话使用，不能自动删。

完成检查：

1. 真实 MCP 握手与 listTools 成功，项目/知识仓、权威配置路径和 develop/main 均正确；能只读加载批准知识，knowledgeContextVersion=2；检查跨项目读范围与本项目写范围。
2. 若支持 devrelay_runtime_status，确认实际加载源码/配置最新；旧工具没有版本诊断不等于新服务已升级。
3. 验证生成凭证及代码 MR 使用同一 integrationBranch；诊断用 preview=true，不创建真实交付凭证。未实现 preview 的旧服务不能靠多传参数假定只读。
4. 验证 .env 忽略、原配置保留、CI 证据和分支保护。main/develop 不允许直接推送，CI 成功不代替人工审核。
5. 客户端 Transport closed 时，检查 stderr、进程及实际注册入口，重新建立客户端连接后再核验。独立 SDK 成功只证明服务可启动，不代表用户原会话已恢复；不通过杀进程冒充重连。

交付安装位置、包版本/指纹、实际 MCP 方式与验证结果、GitLab/CI 部署状态和待人工审核的接入 MR。需要发布治理文件时，仅在用户授权内提交到功能/接入分支，MR 目标为 develop，不直接推送 main。不把令牌、演练项目数据或本次运行记录写进 Skill。
