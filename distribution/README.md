# DevRelay CLI 纯净安装包

安装包的 distribution/solution-guide.md 收录“任务分级的设计依据”，列出 [DORA 变更审批研究](https://dora.dev/research/2019/dora-report/2019-dora-accelerate-state-of-devops-report.pdf#page=49)、[Rust RFC 规范](https://rust-lang.github.io/rfcs/#when-you-need-to-follow-this-process)与 [GOV.UK 原型指南](https://www.gov.uk/service-manual/design/making-prototypes#using-code-prototypes)等原始资料。分级配置见 distribution/modular-workflow-guide.md，日常操作见 distribution/install-use-guide.md。

工作流 v2 支持独立原型、按项目授权范围简化低风险修复的设计审批、按节点配置交付，以及自定义知识模板。配置和迁移见 [模块化流程说明](modular-workflow-guide.md)。

该包提供 devrelay，包含完整流程的服务代码、安装器、配置模板和 Skill；不包含个人 Token、项目专用配置、业务代码、node_modules 或历史交付材料。

完整步骤、配置示例和日常使用见 [安装与使用手册](https://github.com/JesusLike1eSerein/DevRelay/blob/main/安装与使用手册.md)。项目 install 自动创建空 .devrelay/.env，已有认证原样保留。

## 接入已有 CI/CD

选择 existing-ci 模式，仅按项目现有 CI 作业名增加流程检查点，保留测试、构建、部署及服务版本规则。无需根目录 Dockerfile、统一作业名、部署服务器或第二套环境。详见 [关键步骤接入说明](existing-ci-guide.md)。

## 安装与填写引导

CLI 安装后运行 `devrelay init --project <项目根目录>`，进入中文逐项引导；已有配置运行 `devrelay configure --config <配置.json>`。输入 ? 查看字段说明，回车保留原值。两者只保存配置，不执行安装或云端变更。

配置旁自动生成 `<配置名>.guide.md`，说明每个值是什么、如何获取、格式和示例，以及哪些已有 CI 配置会被复用。也可运行 `devrelay guide --config <配置.json>`。全部字段见 [配置填写指南](configuration-guide.md)。

运行 `devrelay validate --config <配置.json>` 一次检查缺项和当前适配器限制，再依次 install --preview、install、重连 MCP、doctor。`init --non-interactive` 保留纯模板方式，JSON 文件名和路径可由 --output 自定。

## 安装 CLI

需要标准 Node.js >=22.12（含 npm）和 Git，并具备该仓库的 Git 读取权限。正式安装使用远端默认分支，记录实际 SHA 并按该提交安装。以下为 main 分支安装命令。如需固定版本，将 #main 换为实际提交 SHA。需要任务分级时，先确认安装源包含 src/task-routing.mjs，MCP 和 CI 支持同一策略。

~~~sh
npm install -g "git+https://github.com/JesusLike1eSerein/DevRelay.git#main"
~~~

使用同一安装目录的 devrelay --version 查看包版本、源码提交和内容指纹。sourceCommit 是生成清单时的源码提交，可能早于发布标签或合并提交。核对所选版本的 distribution/manifest.json 时，以 contentDigest 比对安装内容。

该命令使用 Git 已有的凭据管理，不需要手工下载文件，也不把 Token 写进命令。没有仓库权限时先开通访问，不能用浏览器登录态替代 Git 认证。也可以从 downloads/ 获取纯净 .tgz 后离线指定本地包安装：

~~~sh
npm install -g ./devrelay-mcp-0.6.0-rc.7.tgz
devrelay init --project "你的项目绝对路径"
~~~

修改生成的 devrelay.config.json，再执行：

~~~sh
devrelay install --config devrelay.config.json --preview
devrelay install --config devrelay.config.json
devrelay doctor --project "你的项目绝对路径"
~~~

## 需要填写

项目的 GitLab 代码仓、议题仓、中央知识仓和项目知识目录、项目经理及测试负责人账号、真实测试命令/JUnit 路径、测试和正式部署参数。init 能从 HTTP Git remote 推导代码仓，其他字段按项目填写，不复制试点项目的数据。

个人 GitLab Token 放目标项目被忽略的 .devrelay/.env（GITLAB_TOKEN=...），不能放公开配置。使用共享服务时配置 settings.serverUrl；新版桥接首次连接会自动提交机器码申请，管理员批准后重连，无需填写 MCP Token。留空时使用本地安装的服务。

configureGitLab=false 默认只安装本地流程文件；明确改为 true 后才初始化 GitLab 分支保护、成功流水线要求及项目级自动化凭据。完整 runner-docker 流程需要项目已有 Dockerfile、测试报告、可用 Runner 和真实部署环境。安装器不创建业务代码、不推送、不合并。

## 分支与审核

功能分支 → 人工审核 MR → develop → 自动部署交测 → 人工测试通过 → 项目经理审核发布 MR → main。设计、知识及功能代码都保留人工审核，autoMergeTesting=false。main/develop 禁止直接推送，main 不作为功能交付目标。

安装生成的治理文件需提交独立接入分支并经人工 MR 合入 develop，远端 CI 才能使用。安装目录位于项目 .devrelay/.runtime/service/<版本指纹>，与全局 CLI 的位置独立，卸载 CLI 不会移除项目服务。

## 更新与诊断

安装新版 tgz 后对同一配置重新执行 install。安装器保留旧版本及备份，托管文件被人工修改时会要求合并差异，不删除目录重装。未变化的云端配置不会重复生成令牌；明确轮换使用 install --refresh-cloud。

安装或升级后需重建原客户端 MCP 连接。doctor 验证真实启动入口、加载指纹、项目/知识仓、develop/main 和私密目录忽略；独立诊断成功不代表已断开的原会话恢复。

升级 CLI 后，对已有项目先预览，再应用配置并重连 MCP。共享服务、项目运行时和 CI 副本分别核对。

验收历史以交付轮次（包含流水线 ID）隔离。同一轮相反结论不能覆盖；重新交测须启动新的 develop 流水线，而不是 Retry 旧 job。验收重试复用已成功证据，发布候选按轮次/验收 job 隔离；失败诊断在验收 job 的 devrelay-acceptance-details/operation.json 下载。

经理统一发版：测试人员通过后，由经理在最新已验收的 develop 流水线点击 devrelay-release-batch，汇总多个功能 MR 并冻结发布批次；同批次重试复用版本，新批次动态预留下一版本。之后新增的代码进入下一批。main 发布 MR 仍经经理审核。

## 统一知识结构

安装自带 .devrelay/knowledge-templates/README.md 与简洁模板。项目整体使用 index.md、semantics.md、constraints.md、capabilities.md、relations.md；接口、功能、决策和 Skill 按事实分文件，tasks 仅保留任务历史。设计自动读取索引并展开相关链接，返回未读/截断/未解析依赖；所有知识读取入口默认使用有效定义。

settings.knowledgeReadPaths 默认 ["shared"]，可增加 "projects/<相关项目>"；共享与相关项目只读，写入仍限 knowledgePath。每轮知识提交自动维护项目索引的纯导航段，不因无关导航变化使旧交付凭证失效。原生契约保持原位置与锁定版本，迁移旧文档通过 knowledge-map.json 的 retainedReferences 映射至新权威路径，保留旧文件字节供历史凭证核对。

## 控制磁盘占用

运行时安装到目标项目盘，相同内容指纹重复安装复用；npm ci 使用目标项目 .runtime/cache 下的临时缓存，成功或失败后清理。已有旧运行时可能被其他会话引用，安装器不会自动删除。

全局 npm 安装可指定工具盘，避免默认缓存和全局目录在 C 盘积累（F 盘仅为示例）：

~~~sh
npm install -g --prefix F:/DevTools/devrelay --cache F:/DevTools/npm-cache "git+https://github.com/JesusLike1eSerein/DevRelay.git#main"
F:/DevTools/devrelay/devrelay.cmd init --project F:/Projects/your-project
~~~

这不修改用户全局 npm 设置。项目在 C 盘时其运行时也在 C 盘；如需释放历史运行时，应先关闭引用它的会话、保留当前配置注册的运行时及必要回退版本，再由维护者清理。

本版安装新增 .devrelay/design-rules.md，方案明确分为设计依据、实现思路、关键设计、影响与验证。AI-ENTRY 及设计工具提示同步引用；实现思路必须说明入口、整体流程、已有能力复用、选择原因和修改范围。

议题用例闭环：新项目 requireIssueCases=true，安装生成 issue-template.md 和 self-test-rules.md。自然语言用例在设计中通过 casePlans 逐条回应并固定可执行预期；AI 自动准备运行配方及脚本，再启动功能分支 devrelay-self-test 作业，真实执行 HTTP/脚本并记录结果。交付从 GitLab 成功作业读取精确版本产物、重新比较预期，同时保存 self-test.md 与逐轮 results.json，并在代码 MR 附报告链接。失败/受阻/未执行不能交付，普通续聊照常。模拟项只能满足设计批准的模拟范围。旧凭证保留历史追溯；升级项目当前交付需新用例计划。selfTestImage 需包含 Node.js 22 及项目所需运行时，配方由当前 AI 按真实技术栈准备；页面测试须项目可运行的浏览器脚本，不冒充已实现通用视觉测试。

## 共享服务接入管理

共享服务 /admin 提供设备白名单。客户端自动生成机器码和本机密钥，首次连接提交申请；管理员使用独立 DEVRELAY_ADMIN_TOKEN 登录，核对设备后批准，可设置有效期、拒绝、禁用或重新批准。开发者只在本地填写自己的 GITLAB_TOKEN，批准后重连。机器码不能作为管理员凭据。

设备密钥保存在当前用户目录 .devrelay/device.json，同一用户的多个项目共用，不复制给其他机器或提交 Git。新部署默认关闭 Token 认证；迁移旧客户端时维护人员可显式开启 DEVRELAY_TOKEN_AUTH_ENABLED=true，管理页显示兼容状态。全部迁移后关闭。

页面保留包版本、实际构建身份及部署时间。完整操作见 [安装与使用说明](../docs/DevRelay%20安装与使用说明.md)。
