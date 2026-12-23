# 完整流程项目接入

## 1. 一键安装包

每次安装或升级从远端默认分支解析并记录完整 SHA，按该提交安装 CLI，核对 devrelay --version 及对应清单的内容指纹。仅在明确指定候选标签或离线包时按 downloads/README.md 核对版本和摘要。随后用 devrelay init --project <项目目录> 生成 devrelay.config.json，修改后执行 devrelay install --config devrelay.config.json。增加 --preview 只检查项目及安装计划。

包不含 Token、业务代码、项目专用映射、历史议题或 node_modules。需要 Node.js >=22.12、Git 和访问依赖源；安装 CLI 时由 npm 安装工具依赖，执行 install 时自动安装隔离的服务运行依赖。安装器把服务复制到目标项目忽略的 .devrelay/.runtime/service/版本指纹目录，MCP 不依赖原解压目录。

devrelay.config.json 是安装配置；.devrelay/flow.json 是应用后 MCP 和 CI 使用的项目配置。令牌放目标项目私密 .devrelay/.env；不要写在公开配置内。默认不初始化远端资源；设置 configureGitLab=true 后才执行项目级云端初始化。安装器不自动推送或合并治理代码。

## 2. 填写公开信息

| 配置 | 说明 |
| --- | --- |
| projectRoot | 本机目标项目绝对路径 |
| configureGitLab | 是否初始化 GitLab 分支保护、流水线要求及项目级令牌变量 |
| settings.gitlabUrl / codeRepository | 从目标 Git remote 推导 |
| settings.issueProject | 默认代码仓，也可为独立议题仓 |
| settings.knowledgeRepository / knowledgePath | 既有中央知识仓及项目写入命名空间 |
| settings.knowledgeReadPaths | 额外只读根，如 ["shared", "projects/related"]；不扩大知识写入权限 |
| settings.projectManagers / testReviewers | 真实 GitLab 账号，不复制试点人员 |
| settings.integrationBranch / releaseBranch | develop / main，必须不同 |
| settings.autoMergeTesting | false，代码 MR 等待人工在线审核 |
| settings.testCommand / junitPath | 项目真实测试命令及 JUnit 结果路径 |
| settings.deployment | 真实部署参数，当前完整适配器为 runner-docker |
| settings.serverUrl | 可选；仅填写已升级、已验证的共享 MCP，留空使用包内本地服务 |

完整默认值以devrelay init 生成的 devrelay.config.json 为准。目标项目需要已有 Dockerfile；Runner、Docker、端口、健康检查和生产环境分别验证。SSH/Kubernetes 等部署方式需要对应适配器，不能只填 IP 就声称完成部署。

生态项目共用知识仓时，统一语义、项目约束、可复用能力、接口数据和跨功能依赖保持原权威位置，项目文档使用 projects/<标识>/ 等目录。既有 contracts.lock/OCI 包继续按锁定版本读取，不以知识仓最新 SHA 冒充已采用契约。

## 3. 安装结果

安装器生成或补齐：

- .devrelay/flow.json、AI-ENTRY.md、design-rules.md、桥接/会话工具、凭据示例及忽略规则。
- 根 AGENTS.md 流程入口及 .codex/config.toml MCP 注册，保留无关配置。
- ci/devrelay/ 运行副本及云端流水线，保留已有 test 和自定义 CI 作业。
- .devrelay/.runtime/ 中的隔离服务、依赖和安装/备份记录。

已有同名托管 CI 作业通过 adoptExistingJobs 显式接管；用户定制冲突时停止并比较，不静默覆盖。flow.json 是完整流程权威配置，旧 project.json 入口有 flow.json 时应解析到 flow；冲突的旧 policy 不能覆盖分支。

安装和维护治理文件使用独立接入分支，提交目标为 develop 的 MR，人工审核合入后远端 CI 才能使用。不要把生成了文件称为云端接入已完成。没有部署条件时如实报告缺项。

## 4. 从源码执行

从源码执行时，在新目录获取明确来源并核对远端默认分支提交。

~~~sh
git clone --depth 1 https://github.com/JesusLike1eSerein/DevRelay.git <installSource>
git -C <installSource> remote get-url origin
git -C <installSource> symbolic-ref refs/remotes/origin/HEAD
git -C <installSource> rev-parse HEAD
~~~

指定候选分支/标签时使用用户指定 ref，不擅自选择开发分支；记录实际来源和 SHA。重新阅读该版本的 AGENTS.md、Skill 和本手册，检查 scripts/install-project.mjs 支持 --full-flow。缺少必要修复时不能退回旧 project.json-only 安装。

在核验的源码目录 npm ci 后：

~~~sh
node scripts/install-project.mjs --full-flow --project-root <projectRoot> --settings <public-settings.json>
node scripts/install-project.mjs --full-flow --project-root <projectRoot> --settings <public-settings.json> --apply
~~~

--cloud 按授权增加 GitLab 初始化。与包的一键方式不同，直接源码方式的本地 MCP 默认引用该源码目录，必须将它保留为稳定运行目录，不能删除临时目录后仍声称安装可用。

## 5. 真实运行核验

- 确认实际启动 command、args、DEVRELAY_CONFIG 和项目私密凭据来源，不只检查文件内容。
- 使用真实项目入口完成 initialize、listTools、devrelay_project_context、批准知识的只读读取。
- 新服务调用 devrelay_runtime_status，核对运行路径、配置路径、源码和配置指纹，以及 integrationBranch=develop、releaseBranch=main。
- 交付诊断仅在服务明确支持时使用 devrelay_prepare_delivery 的 preview=true；结果应 receiptCreated=false，不能为了测试安装生成业务交付凭证。
- 重连后验证用户实际客户端；独立 SDK 成功与旧会话恢复分别报告。Transport closed 需重建连接，不能反复重试已断开的 transport，也不能再次杀掉客户端所属服务进程制造断连。
- 分支校验包含：main/develop 不同但 develop 稳定可交付；develop 真变动仍阻断；旧配置缺少测试分支直接报配置错误；旧凭证目标 main 不能供 develop 复用。

## 6. 云端与权限

云端初始化需要 Maintainer 及相应仓库管理权限。个人开发 Token 与云端身份隔离；自动化凭据只存 GitLab masked/protected 变量，环境分别限于测试与生产。按实际到期策略轮换，不把初始化当成永久免维护。

已有 develop/main 保护规则必须核查，不以“分支已受保护”推断禁止直接推送。功能代码 MR 经 CI 门禁后人工审核合入 develop；人工 QA 通过后仅记录结论，由经理点击 devrelay-release-batch 将本流水线覆盖的全部待发布变更冻结为一个批次，再创建供经理审核合入 main 的发布 MR。同批次重试复用版本，新批次原子预留下一版本；内部 devrelay-version/ 和 devrelay-batch/ 标签是防重复记录，不是正式发布版本。CI/CD 自动部署、生成交测文档、版本标签和版本差异；不代点测试验收。

如使用旧版 webhook，只在兼容版本及真实 CI 产物都核验后按原文档接入；完整流程优先使用所安装的云端流水线，不能混用旧回调的默认分支语义。

交付时分别报告本地文件、真实 MCP、远端治理 MR、GitLab 初始化、CI/测试部署及正式发布状态。日常用户只输入“开发议题 #编号”，测试退回继续原议题，不让用户管理内部工作标识、引用或 SHA。

## 知识结构与磁盘占用

安装后 .devrelay/knowledge-templates/README.md 及模板随版本生成。统一结构使用项目 index.md、semantics.md、constraints.md、capabilities.md、relations.md；interfaces/、features/、decisions/、skills/ 按事实创建，tasks/ 保留历史。设计自动展开索引与依赖链接，coverage 返回未读及未解析关系；初读/补读统一返回有效定义。knowledge-map.json 的 retainedReferences 可将迁移旧路径映射到新文档，保留旧字节和历史凭证，后续只改新路径。元数据映射需单独审核，不迁移或升级原生契约。

运行时位于目标项目 .devrelay/.runtime/service/<指纹>，同版本重复安装复用。依赖下载采用同项目盘 .runtime/cache/npm-install-* 临时缓存，正常成功/失败均清理。仍被旧会话引用的运行时不自动删除。

避免全局 npm 在 C 盘积累，可指定工具盘（示例 F 盘，PowerShell 示例，工具目录可调整）：

~~~powershell
$repo = "https://github.com/JesusLike1eSerein/DevRelay.git"
$head = git ls-remote --exit-code $repo HEAD
if ($LASTEXITCODE -ne 0 -or $head -notmatch '^([0-9a-f]{40})\s+HEAD$') { throw "无法读取默认分支 SHA" }
$sha = $Matches[1]
Write-Output "DevRelay $sha"
npm install -g --prefix F:/DevTools/devrelay --cache F:/DevTools/npm-cache "git+$repo#$sha"
if ($LASTEXITCODE -ne 0) { throw "安装 CLI 失败" }
F:/DevTools/devrelay/devrelay.cmd --version
~~~

该命令不修改用户全局 npm 配置。工具盘可更换；项目在 C 盘时其运行时也在 C 盘，应把项目放到目标盘。安装器不清理用户的全局 npm 缓存，不影响其他工具。

设计规则随安装生成在 .devrelay/design-rules.md，AI-ENTRY 和工具提示共同引用。方案包含设计依据、实现思路、关键设计、影响与验证；实现思路明确入口、整体流程、已有能力复用、选择原因和范围，伪代码负责说明关键逻辑。此为 AI 编写规则，MCP 不冒充语义完整性审核。

议题用例闭环（rc.7）：新项目 requireIssueCases=true，安装生成 issue-template.md 和 self-test-rules.md。自然语言用例在设计中通过 casePlans 逐条回应并固定可执行预期；AI 自动准备运行配方及脚本，再启动功能分支 devrelay-self-test 作业，真实执行 HTTP/脚本并记录结果。交付从 GitLab 成功作业读取精确版本产物、重新比较预期，同时保存 self-test.md 与逐轮 results.json，并在代码 MR 附报告链接。失败/受阻/未执行不能交付，普通续聊照常。模拟项只能满足设计批准的模拟范围。旧凭证保留历史追溯；升级项目当前交付需新用例计划。selfTestImage 需包含 Node.js 22 及项目所需运行时，配方由当前 AI 按真实技术栈准备；页面测试须项目可运行的浏览器脚本，不冒充已实现通用视觉测试。

安装填写入口：setup --project 为中文交互；configure --config 继续填写已有 JSON（备份原件）；guide --config 查看说明；validate --config 一次报告缺项与适配问题。init 在交互终端默认进入引导，脚本/AI 环境可 --non-interactive。引导生成配置旁 .guide.md，配置文件可自定义路径，不需要单独个人 Skill。
