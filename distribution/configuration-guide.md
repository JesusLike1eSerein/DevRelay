# 0.6.0 模块化配置

节点默认全部开启，按项目可关闭；知识支持内置、自定义模板和提示词；main 交测/Release 发布不再要求两个分支。新增字段、操作及迁移以 [模块化流程说明](modular-workflow-guide.md) 为准。以下 develop/main 示例属于旧 branch-promotion 模式。

项目可在 settings.workflow.taskRouting 限定免完整设计与审批的修复范围。配置示例见[原型与任务分级](modular-workflow-guide.md#原型与任务分级)，审批取舍见[分级设计依据与原始资料](solution-guide.md#任务分级的设计依据)。

# 先选择接入方式

已有 CI/CD（包括多服务项目）选择 `settings.ciAdapter.mode=existing-ci`：只对接关键作业结果，不填写部署主机、目录或容器。具体字段及流程见 [已有 CI/CD 接入](existing-ci-guide.md)。下文的 Dockerfile、test/JUnit、test/production 部署参数只适用于 runner-docker 单容器模式。

# DevRelay 配置填写指南

## 使用顺序

首次接入运行 `devrelay init --project <项目绝对路径>`，按中文提示填写，完成后会显示摘要和未解决项。已有 JSON 用 `devrelay configure --config <配置路径>` 继续填写。两者只保存配置和旁边的说明文件，不安装、不推送、不改云端资源。

需要脚本化生成时使用 `devrelay init --project <项目路径> --non-interactive`。交互终端中的 init 默认进入引导；非交互环境继续生成模板。

配置不要求使用固定文件名。默认名为 devrelay.config.json，可以用 --output 指定 devrelay/.config.json 等路径。后续命令必须用 --config 指向同一个文件；相对路径以执行命令时的当前目录为准。JSON 没有注释语法，说明保存在 <配置文件>.guide.md。

先运行 `devrelay validate --config <配置路径>`，一次查看缺项及适配限制；这只做本地检查，不测试 GitLab 权限、端口占用和服务连通性。修正后运行 `devrelay install --config <配置路径> --preview` 预览，再运行不带 --preview 的 install。安装后重新连接 MCP，并执行 `devrelay doctor --project <项目路径>`。

## 1. 项目与仓库

projectRoot：现有 Git 仓库的绝对根目录，例如 F:/Projects/my-app。Windows JSON 中建议使用正斜线；反斜线需要写成双反斜线。CLI、配置文件和项目目录可以分开；服务运行时安装在 projectRoot 所在盘。

settings.project.name：项目显示名，例如订单服务；不影响 GitLab 仓库地址。

settings.gitlabUrl：GitLab 实例根地址，包含真实端口及实例子路径（如有），例如 http://gitlab.example.com:10180。不填 /api/v4 或具体项目路径，不附用户名/密码。可从 remote 自动推导普通 HTTP 实例地址，使用子路径或 SSH 时需核对。

settings.codeRepository：代码仓在 GitLab 的完整路径，例如 team/backend/order-service；可用同一 GitLab 实例的项目 URL。不是本机路径。推荐不带 .git、不带 /-/tree/main。init 会尝试从 origin 推导，仍需核对。

settings.issueProject：需求议题所在的 GitLab 仓库路径，通常与 codeRepository 相同；团队集中管理需求时填实际议题仓。

settings.knowledgeRepository：中央知识所在的 GitLab 仓库完整路径，例如 team/engineering-knowledge。需要已存在且已初始化默认分支；安装不自动创建知识仓。多个项目可共用同一仓库。不要填项目组名称代替仓库，也不要在没有核对时把现有契约仓当成可写知识仓。

settings.knowledgePath：本项目在知识仓中允许写入的目录，例如 projects/order-service。不是本机目录，也不带知识仓 URL；同一个生态的子项目分别使用不同目录。已有权威知识保留原位，不因接入复制或升级契约。

settings.knowledgeReadPaths：额外允许读取的知识目录数组，例如 ["shared", "projects/inventory-service"]；没有则填 []。默认 ["shared"]。只扩大读取范围，不授予跨项目写入。

settings.knowledgeRef（可选）：知识仓批准分支，通常省略或 null，使用其默认分支。当前设计/知识 MR 发布到知识仓默认分支，故不要将它随意指向另一个未批准分支。

## 2. 人员、分支与门禁

settings.projectManagers：项目经理 GitLab 用户名数组，例如 ["zhangsan", "lisi"]。使用个人资料里的 username，不是中文显示名、邮箱、用户 ID 或 @username；这些用户需有对应代码/知识仓的审核合并权限。

settings.testReviewers：有权记录测试通过/退回的 GitLab username 数组，格式同上。开发者自己的 Token 不决定测试负责人是谁。

settings.integrationBranch：功能 MR 审核后合入并部署测试的分支，默认 develop。

settings.releaseBranch：项目经理审核发布的分支，默认 main。两者必须不同。已有项目的分支策略先核对再接入，不因 init 自动改变云端分支。

settings.workflowVersion：保持 2，启用当前完整流程。

settings.schemaVersion：保持 1，表示项目配置 JSON 的格式版本，与 workflowVersion 和发布版本号分别管理。

settings.autoMergeTesting：保持 false；代码 MR 必须在线人工审核合并。

settings.requireDesignApproval、requireSelfTestRecord、requireTestReport、requireArtifactManifest：通常全部保持 true，分别保留设计审核、自测、CI 测试报告及构建清单要求，不通过关闭它们掩盖适配问题。

settings.requireIssueCases：新项目保持 true，议题需要自然语言测试用例，设计逐条对应，交付校验实际执行记录。

settings.requiredIssueFields（可选）：通常不填。默认值为 ["issue_open", "triaged", "requirements", "developer", "expected_completion_date", "acceptance_criteria", "test_owner", "test_environment"]，依次对应议题打开、已分诊、需求、开发人、预计日期、验收项、测试人、环境。不需要手动给议题指定内部 ID 或 SHA。

## 3. 测试

settings.testCommand：CI 实际运行的测试命令，只在根 CI 没有名为 test 的作业时用于生成该作业。例如 Node 原生测试可填 node --test --test-reporter=junit > junit.xml。需要安装依赖时一并包含实际安装步骤。Java/.NET/前端不能照抄 Node 示例，应使用能生成 JUnit XML 的真实项目命令；.NET 的 TRX 不能直接改后缀当成 JUnit。

settings.testImage：运行上述普通测试作业的镜像，例如 node:22.19.0-alpine；必须包含项目所需运行时（.NET、JDK 等）或在命令中准备。它不是应用镜像，也不是部署服务器地址。根 CI 已有 test 作业时，保留原作业镜像和脚本，不按这个值重建。

settings.junitPath：测试产出的 JUnit XML 路径，相对于 CI 项目根目录，例如 junit.xml 或 reports/**/*.xml；不是本机绝对路径。脚本必须真正生成它。根 CI 已有 test 作业时，核对该作业实际 reports.junit 设置。

settings.selfTestImage（可选）：逐例自测执行器的镜像，默认 node:22.19.0-alpine。执行器要求 Node >=22.12，同时须能运行项目实际应用/浏览器测试。普通 testImage 不会自动替代它；复杂项目使用同时包含所需运行时的镜像。

逐例运行配方 self-test-execution.json 是功能实现后的项目适配文件，由当前 AI 按真实技术栈生成；安装配置不要求预先填每条用例命令。

## 4. 部署（当前内置适配器的边界）

settings.deployment.test 与 settings.deployment.production 分别填写测试和正式配置，结构相同。

driver：当前内置完整适配器只支持 runner-docker，含义是在所选 GitLab Docker Runner 挂载的 Docker daemon 上运行一个应用容器。它不会因为填了 host 就 SSH 到另一台机器，也不部署多套 Compose/Kubernetes 服务。

host：部署完成后用户可访问的 IP/域名，只用于生成 http://host:port 地址。例如 test.example.com；不带协议、端口或路径。它不是远程部署登录地址。实际部署位置取决于 Runner/Docker daemon；选错 Runner 无法靠修改 host 纠正。

port：Docker 宿主映射端口，整数 1024～65535；例如 31000。测试/正式共用宿主时必须避免冲突，校验器不探测真实端口占用。

containerPort：应用在容器内真正监听的端口，整数 1～65535，例如 3000、8000 或 80；与 Dockerfile/应用监听配置一致，不等同于宿主端口。

healthPath：容器内部 HTTP 健康检查路径，例如 /health，必须真实存在并返回成功状态。不是完整 URL；内置适配器暂不支持带鉴权头、查询串或复杂业务握手的健康检查。

当前适配器还要求项目根目录有可构建的 Dockerfile，应用可从这一个镜像直接启动。镜像加载、部署、回滚、健康检查及版本关联由生成的 CI 完成。复杂多服务仓库、已有 Compose/Helm、需要容器网络/卷/额外环境或已有按服务发布体系，需先做适配，不能填随机端口或伪造 Dockerfile 冒充接入成功。

## 5. 发布版本

settings.releaseVersion.initial：没有已发布正式标签时的首个版本数字，例如 0.1.0，不带 v。不是当前应用 package.json 的版本，也不表示每次安装重新从这个值开始。

settings.releaseVersion.bump：新发布批次的自动递增级别，patch（修订）、minor（次版本）或 major（主版本）。例如已有 v1.2.3 且 bump=patch，下一批通常为 v1.2.4；同批次重试复用已分配版本。

settings.releaseVersion.prefix：通常保持 v，形成 v1.2.4 标签。已有 <服务>/vX.Y.Z 等按服务的发布体系，不能只修改 prefix 就声称通用单版本适配器兼容，需要保留并接入原发布逻辑。

## 6. 安装行为、已有 CI 与私密值

configureGitLab：默认 false，只生成本地流程、CI、MCP 文件，不表示云端已接入。true 还会尝试初始化分支保护、流水线要求与项目级自动化变量，需要 Maintainer 等相应权限。它不会自动提交或合并项目代码；生成的治理文件仍需经 MR 人工合入 develop。

settings.serverUrl（可选）：只有使用已部署并验证版本的共享 MCP 才填写 HTTP MCP 地址，例如 https://mcp.example.com/mcp。不填则使用目标项目内的隔离运行时。它不是 GitLab URL，也不是应用部署 URL。

settings.adoptExistingJobs（可选）：只有明确准备接管已有同名 CI 作业时才填写，例如 ["build-image"]。先比较已有内容，不通过填写它来自动忽略不兼容。现有多作业/多服务 CI 需要独立适配；仅有一个 test 作业才能按当前自动安装方式复用。

个人 GITLAB_TOKEN 只放目标项目忽略的 .devrelay/.env，不能写入安装 JSON，也不要把真实 Token 发给聊天。权限按实际仓库与 API 操作授予；共享服务另需私密访问令牌时也只放私密环境文件。安装器不会从其他项目借用凭据。

CLI 全局安装时用 --prefix 和 --cache 指定工具盘；项目运行时在 .devrelay/.runtime/service/<内容指纹>，同版本复用，npm ci 的项目盘临时缓存结束清理。没有自动删除仍可能被会话使用的旧运行时。

## 完成判断

validate 通过仅证明配置及本地形态可继续预览；preview 通过仅证明可生成文件；install 结束仅说明本地已安装（按配置可能初始化 GitLab）。还需治理 MR 人工审核、实际 MCP 诊断、CI 成功及真实部署/验收。各阶段分别报告，不能只因 JSON 填完就声称项目全部接入。

## 共享服务接入管理

共享服务 /admin 提供设备白名单。客户端自动生成机器码和本机密钥，首次连接提交申请；管理员使用独立 DEVRELAY_ADMIN_TOKEN 登录，核对设备后批准，可设置有效期、拒绝、禁用或重新批准。开发者只在本地填写自己的 GITLAB_TOKEN，批准后重连。机器码不能作为管理员凭据。

设备密钥保存在当前用户目录 .devrelay/device.json，同一用户的多个项目共用，不复制给其他机器或提交 Git。新部署默认关闭 Token 认证；迁移旧客户端时维护人员可显式开启 DEVRELAY_TOKEN_AUTH_ENABLED=true，管理页显示兼容状态。全部迁移后关闭。

页面保留包版本、实际构建身份及部署时间。完整操作见 [安装与使用说明](../docs/DevRelay%20安装与使用说明.md)。
