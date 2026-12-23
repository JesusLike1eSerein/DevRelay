# DevRelay 安装与使用说明

本说明适用于 DevRelay 工作流 v2。要确认项目能否使用独立原型与任务分级，请核对当前 MCP、项目配置及 CI 副本。共享服务的确切构建以管理页展示的构建标识、源码提交和内容指纹为准。

本文面向接入维护人员、开发者、审核人、测试负责人和项目经理，按从安装到日常交付的顺序说明如何使用 DevRelay。主示例采用公司共享 MCP、existing-ci 和 main 交测加 GitLab Release 正式发布；保留分支晋级及单容器接入说明。

首次接入按第 1 至 7 节操作；日常开发看第 8 至 10 节；经理发版看第 11 节；升级和排障看第 12 至 14 节。所有示例目录、仓库、用户名和 CI 作业名都需换成项目实际值。

## 快速执行

安装 CLI 后，仍按 init → 预览 → 安装 → doctor 执行。devrelay 已在 PATH 时可直接使用短命令；未配置 PATH 时使用第 2 节的完整命令路径。

```powershell
devrelay init --project "你的项目绝对路径"
# 按引导填写，或编辑生成的 devrelay.config.json
devrelay install --config devrelay.config.json --preview
devrelay install --config devrelay.config.json
devrelay doctor --project "你的项目绝对路径"
```

安装后在项目忽略的 .devrelay/.env 填写本人 GITLAB_TOKEN。共享模式的第一次 doctor 或 MCP 连接会自动提交机器码申请；管理员批准后重连并再次 doctor，无需领取或填写 MCP Token。本地运行模式不需要设备白名单审批。安装器仍不自动提交、推送或合并项目代码。

## 1 安装前准备

准备已初始化并检出的 GitLab 代码仓，以及已有首提交的知识仓。projectRoot 必须指向 Git 仓库根目录，不能填 monorepo 的服务子目录。代码仓、议题仓与知识仓可以分别配置；知识仓可以共用，但每个项目应明确自己的写入目录。

本机安装标准 Node.js 22.12 或以上版本和 Git，并确保本人有安装包仓库的 Git 读取权限。浏览器登录与 Git 命令行认证分别管理。

接入人员需要确认以下信息：

| 信息 | 示例或说明 |
| --- | --- |
| 项目根目录 | F:/Projects/my-app |
| GitLab 实例地址 | https://gitlab.example.com |
| 代码仓与议题仓 | team/my-app 或独立议题仓完整路径 |
| 知识仓与写入目录 | team/engineering-knowledge 和 projects/my-app |
| 经理与 QA | GitLab username，不带 @，不是中文显示名 |
| 原生 CI 检查点 | 实际测试、构建、交测与正式发布作业名 |
| 发布方式 | main 加 GitLab Release，或 develop 到 main |
| MCP 方式 | 团队共享服务或项目本地运行时 |

已有 CI、多个服务、Compose 或 Kubernetes 项目选择 existing-ci。没有 CI 且确实只有单镜像单容器时，可选择 runner-docker，详见第 6 节。

## 2 安装 CLI

### 选择安装源

下面以 F 盘为工具目录。复制下面这一条命令即可安装远端 main 分支的 CLI：

```powershell
npm install -g --prefix "F:/DevTools/devrelay" --cache "F:/DevTools/npm-cache" "git+https://github.com/JesusLike1eSerein/DevRelay.git#main"
```

命令沿用 Git 凭据管理，不把 Token 写进下载地址。工具目录可按本机情况调整；使用后文的完整命令路径时，无需先修改 PATH。需要升级时重新执行同一条命令，再按第 12 节升级项目。

需要复现某个确切版本时，由维护人员将 `#main` 换成已核对的完整提交 SHA 或版本标签。AI 执行项目安装时负责获取并记录安装源 SHA；日常用户无需手动拆解 Git 查询步骤。明确指定候选分支或离线包时，单独标明候选身份。

使用同一安装目录的 devrelay --version 查看包版本、源码提交和内容指纹。sourceCommit 是生成清单时的源码提交，可能早于发布标签或合并提交。核对所选版本的 distribution/manifest.json 时，以 contentDigest 比对安装内容。使用分级前请确认所选提交包含 src/task-routing.mjs，且共享服务和目标项目的 CI 均已配套更新。

### 下载包安装方式

使用维护人员提供、已标明来源提交与 SHA256 的安装包，同时取得对应 .sha256 文件。核对文件摘要后安装：

```powershell
$DevRelayPackage = "F:/Downloads/devrelay-mcp-0.6.0-rc.7.tgz"
Get-FileHash $DevRelayPackage -Algorithm SHA256
npm install -g --prefix "F:/DevTools/devrelay" `
  --cache "F:/DevTools/npm-cache" $DevRelayPackage
```

同一包版本可能有不同候选构建，不能仅凭文件名判断内容。包不含 node_modules，安装本地 tgz 仍需 npm 源、企业镜像或有效依赖缓存；仅下载 tgz 不等于已具备完全离线安装条件。

### 定义后续命令变量

以下变量只对当前 PowerShell 生效；重开终端后重新定义：

```powershell
$DevRelayCtl = "F:/DevTools/devrelay/devrelay.cmd"
$ProjectRoot = "F:/Projects/my-app"
$ConfigFile = "$ProjectRoot/devrelay.config.json"
& $DevRelayCtl --help
```

## 3 用中文向导生成配置

首次运行：

```powershell
& $DevRelayCtl init --project $ProjectRoot --output $ConfigFile
```

向导输入 ? 查看当前字段解释，直接回车保留当前值。主示例按以下方式选择：

| 向导项目 | 主示例填写方式 |
| --- | --- |
| 发布模式 | gitlab-release |
| 关闭的流程节点 | -，表示十一个节点全部开启 |
| 允许轻量修复的文件或目录 | 首次留空沿用项目流程。按第 5 节限定范围后，可继续填写优先保护的高风险路径 |
| 测试集成分支 | main，正式分支会同步使用 main |
| 知识产出 | 先选 builtin；已有模板可直接选 templates |
| CI 接入模式 | existing-ci |
| 交测前原生作业 | 填本项目测试、构建、部署作业，逗号分隔 |
| 发布前原生作业 | 填支持正式标签的发布作业；无额外部署则按项目决定留空 |
| 共享 MCP 地址 | http://127.0.0.1:8787/mcp |
| 初始化 GitLab 规则 | 首次建议 n，先审阅本地变化 |

向导只保存输入配置和说明，不立即安装或修改 GitLab。生成 devrelay.config.json 及旁边的 devrelay.config.json.guide.md。

已有配置继续填写：

```powershell
& $DevRelayCtl configure --config $ConfigFile
& $DevRelayCtl guide --config $ConfigFile
```

AI 或脚本环境没有交互终端时，先生成模板再编辑：

```powershell
& $DevRelayCtl init --project $ProjectRoot --output $ConfigFile --non-interactive
& $DevRelayCtl guide --config $ConfigFile
```

JSON 不支持注释。后续 validate、install 都指向同一份 ConfigFile，不要重复生成另一个文件后混用。

## 4 完整配置示例与字段解释

### main 交测及 Release 发布的完整示例

下面可作为结构参考。settings 中的 serverUrl 选择公司共享模式；configureGitLab=false 先执行本地接入。原生作业名必须替换成项目真实名称，正式发布作业需要支持所选正式标签。

```json
{
  "projectRoot": "F:/Projects/my-app",
  "configureGitLab": false,
  "settings": {
    "schemaVersion": 1,
    "workflowVersion": 2,
    "gitlabUrl": "https://gitlab.example.com",
    "project": {"name": "my-app"},
    "codeRepository": "team/my-app",
    "issueProject": "team/my-app",
    "knowledgeRepository": "team/engineering-knowledge",
    "knowledgePath": "projects/my-app",
    "knowledgeReadPaths": ["shared"],
    "knowledgeRef": null,
    "projectManagers": ["manager_user"],
    "testReviewers": ["qa_user"],
    "integrationBranch": "main",
    "releaseBranch": "main",
    "autoMergeTesting": false,
    "requireDesignApproval": true,
    "requireSelfTestRecord": true,
    "requireIssueCases": true,
    "requireTestReport": true,
    "requireArtifactManifest": true,
    "workflow": {
      "releaseMode": "gitlab-release",
      "nodes": {
        "issue": true,
        "knowledgeRead": true,
        "design": true,
        "designApproval": true,
        "selfTest": true,
        "knowledgeUpdate": true,
        "knowledgeApproval": true,
        "codeReview": true,
        "handoff": true,
        "acceptance": true,
        "release": true
      }
    },
    "knowledgeOutput": {"mode": "builtin"},
    "ciAdapter": {
      "mode": "existing-ci",
      "runtimeImage": "node:22.19.0-alpine",
      "environment": {
        "mode": "shared",
        "name": "开发测试环境"
      },
      "checkpoints": {
        "handoff": {
          "afterJobs": ["native-test", "native-build", "native-deploy-test"]
        },
        "publish": {"afterJobs": ["native-release"]}
      }
    },
    "releaseVersion": {
      "prefix": "v",
      "initial": "0.1.0",
      "bump": "patch"
    },
    "serverUrl": "http://127.0.0.1:8787/mcp"
  }
}
```

### 项目与知识字段

projectRoot 是本机绝对路径。Windows JSON 建议使用 /；如果使用反斜杠，应按 JSON 规则转义。gitlabUrl 是 GitLab 实例，不是仓库 URL、MCP 地址或 /api/v4 地址。

codeRepository、issueProject、knowledgeRepository 填 namespace/project 完整路径；也支持同一 GitLab 实例的仓库 HTTP URL。knowledgePath 是知识仓内的项目写入根目录，不能填本机目录。

knowledgeReadPaths 是额外只读知识根目录，可以包含 shared 和明确授权的关联项目，最多 20 个。它不会扩大知识写入权限。knowledgeRef 通常留空或 null，使用批准分支；不要随意改成未审核分支。

### 人员与版本字段

projectManagers 与 testReviewers 填真实 GitLab username；账号还需具有对应仓库和操作权限。schemaVersion=1 表示配置格式，workflowVersion=2 表示流程版本，均与产品或业务发布版本分别管理。

releaseVersion.initial 是无正式版本时的起始数字；bump 为 patch、minor 或 major；prefix 用于形成正式标签。已有正式标签后，会据当前版本计算下一版，不会每次安装都从 initial 重来。

### CI 检查点字段

handoff.afterJobs 填交测前必须成功的原生 CI 作业，启用 handoff 时不能为空。publish.afterJobs 填正式发布时需要运行并等待的原生作业；在 main Release 模式下，留空代表只验证和记录已测版本，不额外启动业务部署。

DevRelay 会核对作业属于当前流水线、当前 SHA、状态为 success 且不是 allow_failure。不能把 skipped 或允许失败的作业作为交测完成依据。

runtimeImage 包含 Node 22.12 或以上，用于流程脚本。逐例自测还需要项目运行时、浏览器等能力时，在 ciAdapter.selfTestImage 中指定实际准备好的镜像。DevRelay 不会只凭这个镜像名称就生成完整业务环境。

原生 CI 若有镜像清单，可在 handoff 或 publish 检查点配置 manifest，指定该检查点已列出的作业与产物路径；清单应包含准确 commitSha、镜像 reference 和 sha256 digest。没有完整镜像证据时，不声称已验证全部服务镜像。

## 5 知识模板和流程开关

### 直接使用 Markdown 文件

先在项目中准备普通 .md 文件，例如：

```text
my-app/
  docs/knowledge-templates/
    feature.md
    api.md
    team/decision.md
```

feature.md 可以直接用编辑器写成：

```markdown
# 功能知识

## 业务规则
记录本功能真正实现的规则和边界。

## 实现位置
记录代码文件、入口和已有能力复用。

## 依赖与回归
记录调用方、共享数据、关联影响及回归范围。
```

在安装输入 settings 中设置：

```json
{
  "knowledgeOutput": {
    "mode": "templates",
    "templates": [
      "docs/knowledge-templates/feature.md",
      "docs/knowledge-templates/api.md"
    ]
  }
}
```

整个目录更省事：

```json
{
  "knowledgeOutput": {
    "mode": "templates",
    "templates": ["docs/knowledge-templates"]
  }
}
```

也可运行 configure，选择 templates，再在“自定义模板文件或目录”输入路径，多个路径用逗号分隔。这里填写实际路径，不要求另写一个 JSON 模板清单。

相对路径以目标项目根目录为准，也支持绝对路径和带中文、空格的路径。单文件按文件名安装；目录保留内部相对层级。模板源统一使用小写 .md 扩展名，避免扩展名校验失败；目录会跳过隐藏项和其他非模板格式，不使用符号链接。最多 30 个模板，每个最多 100000 字符，安装路径不能重名，大小写不同也视为重名。

Word、PDF 文件不能直接作为此版本的模板源。应把规范整理成 Markdown 再引用。团队共享时建议把模板源放进项目仓库，便于其他电脑获得相同文件；个人绝对路径不会自动复制到其他电脑。

### 模板如何更新和生效

执行 install 后，模板复制到 .devrelay/knowledge-templates，正文快照写入 flow.json 与 knowledge-output.json。AI 按自定义模板组织知识，不自动套用内置知识目录和索引规则。

修改源模板后依次 validate、预览、install、重连 MCP，再通过治理 MR 同步云端。只修改源文件不会自动刷新已安装快照。旧版 {path, content} 配置仍可使用，不必立即迁移。

共享模式会发送配置中的模板快照，整个项目上下文编码后有 12000 字符限制。模板应简短，大篇资料放到知识仓文档引用；单模板的字符上限不等于共享请求可以携带同等大小的正文。

### 内置模板与提示词

保留内置方式：

```json
{"knowledgeOutput":{"mode":"builtin"}}
```

只按编写要求沉淀已有知识：

```json
{
  "knowledgeOutput": {
    "mode": "prompt",
    "prompt": "沿用项目现有文档，增量记录本轮业务规则、接口、实际实现位置、依赖和回归范围。"
  }
}
```

提示词不能为空，最长 20000 字符。三种方式均遵守已配置的审核和版本规则。切换模式后，旧模板可能留作历史文件，AI 以当前 knowledge-output.json 为准。

### 限定哪些任务可以简化设计

工作流 v2 默认沿用项目流程。需要允许部分修复免完整设计和经理审批时，在 configure 向导填写轻量范围和高风险路径，或将以下字段加入 settings.workflow，保留原有 nodes 和 releaseMode。示例只允许样式、指定翻译文件与标签测试目录，排除访问控制样式。

```json
{
  "taskRouting": {
    "lowRiskPaths": ["web/styles/", "web/i18n/zh.json", "tests/labels/"],
    "highRiskPaths": ["web/styles/access/", "services/accounts/"]
  }
}
```

目录使用仓库相对路径并以 / 结尾，文件按完整路径匹配，不支持通配符。高风险范围优先。应把确实需要改动的测试文件纳入评估。如果每次自测都需要修改 .devrelay/self-test-execution.json，项目可单独授权这个文件。团队不愿简化其审核时，相关任务按完整设计处理。

分级要求项目开启 design、designApproval、selfTest 和 codeReview。轻量路径留空表示首次不启用，修改已有配置时填 - 可关闭分级。小修复依然遵守 issue、知识更新、验收和发布等项目开关。按第 7 节校验、预览、安装并更新 CI，重连后核对 devrelay_runtime_status 返回的 flowPolicy.taskRouting。

选择这些约束的原因及研究出处见《DevRelay 完整方案说明》第 11 节。原型入口独立于 taskRouting 开关。

### 单独关闭流程节点

未启用任务分级时，可以在 settings.workflow.nodes 中单独设置节点，例如将 selfTest 设为 false，其他节点保持 true。节点名称包括 issue、knowledgeRead、design、designApproval、selfTest、knowledgeUpdate、knowledgeApproval、codeReview、handoff、acceptance、release。

configure 向导可输入需关闭的名称，用逗号分隔；- 表示全部开启。关闭 design 会连带跳过 designApproval；knowledgeUpdate 连带 knowledgeApproval；handoff 连带 acceptance。关闭表示跳过，不生成虚假的通过记录。切换后重新安装并审核治理变更。

## 6 其他接入方式

### 选择项目本地 MCP

在 configure 中把共享地址清除，或从 settings 删除 serverUrl，然后重新预览并安装。MCP 将使用项目 .devrelay/.runtime/service 下的隔离运行时，只需要本人的 GITLAB_TOKEN，不需要公司共享 MCP 口令。

CLI 的安装位置与项目运行时不同。卸载全局 CLI 不会自动删除项目运行时；更新 CLI 也不会自动升级所有项目的配置、CI 工具副本和现有连接。

### 保留 develop 到 main 模式

在完整示例中修改这些 settings 字段，其他映射继续使用本项目实际值：

```json
{
  "integrationBranch": "develop",
  "releaseBranch": "main",
  "autoMergeTesting": false,
  "workflow": {"releaseMode": "branch-promotion"},
  "releaseVersion": {
    "prefix": "devrelay-batch-v",
    "initial": "0.1.0",
    "bump": "patch"
  }
}
```

这是一段需要合并到原配置的字段片段，不是完整安装配置。需要保留原 workflow.nodes；修改 releaseMode 时不要误删已有开关。existing-ci 分支晋级使用 devrelay-batch-v 前缀，与项目原有服务版本分开。

### 没有 CI 的单容器项目

选择 runner-docker。该方式仅用于根目录 Dockerfile、单镜像单容器项目；gitlab-release 模式要求 existing-ci，因此此方式使用两个不同的集成与正式分支。

需填写真实 testCommand、testImage、junitPath，以及 deployment.test、deployment.production 的 driver、host、port、containerPort、healthPath。宿主端口为 1024 至 65535，容器端口为 1 至 65535；测试和正式环境在同宿主时应避开冲突。

host 只生成访问地址，实际部署在 Runner 对应的 Docker daemon；它不是 SSH 目标。项目脚本必须真正产生 JUnit，不能将 TRX 改后缀充当 JUnit。更复杂的部署拓扑应先有原生 CI，再接入 existing-ci。

## 7 安装到项目并接入云端

### 本地校验和安装

```powershell
& $DevRelayCtl validate --config $ConfigFile
& $DevRelayCtl install --config $ConfigFile --preview
& $DevRelayCtl install --config $ConfigFile
```

validate 检查本地配置和模板；预览检查安装能否生成文件，不写入项目，不初始化 GitLab。正式 install 才生成文件。三者通过均不能单独证明 Runner、云端权限或业务环境已通过验证。

主要生成的内容如下：

| 路径 | 用途 |
| --- | --- |
| .devrelay/flow.json | MCP 与 CI 的项目权威配置 |
| .devrelay/AI-ENTRY.md | 当前 AI 的流程执行入口 |
| .devrelay/design-rules.md | 设计依据、实现思路、关键设计及验证要求 |
| .devrelay/issue-template.md | 议题和测试用例参考 |
| .devrelay/self-test-rules.md | 自测执行及证据要求 |
| .devrelay/knowledge-output.json | 当前知识产出方式 |
| .devrelay/knowledge-templates/ | 当前模式安装的模板文件 |
| .devrelay/.env | 本机私密认证，已有文件保留 |
| .devrelay/.runtime/ | 隔离运行时、安装记录与备份 |
| .codex/config.toml | 本机项目 MCP 注册 |
| ci/devrelay/ 与根 CI | 云端流程工具、include 和规则 |
| AGENTS.md | 追加流程入口，保留原项目规范 |

### 填写本人认证

正式项目 install 会创建空的 .devrelay/.env；已有文件不覆盖。打开本项目文件，在本机编辑器填写：

```powershell
notepad "$ProjectRoot/.devrelay/.env"
```

文件格式如下，只在本机填写真实值：

```dotenv
GITLAB_TOKEN=本人的GitLab个人访问令牌
```

GitLab PAT 用于项目 API，按实际操作授予 api 范围与仓库权限，并设置到期时间；它与 clone、push 的 Git 认证不同。共享 MCP 默认使用设备白名单，不再要求填写 DEVRELAY_MCP_HTTP_TOKEN，更不能把机器码填进 DEVRELAY_ADMIN_TOKEN。

确认私密文件和运行时被 Git 忽略：

```powershell
git -C $ProjectRoot check-ignore .devrelay/.env .devrelay/.runtime/install.json
```

### 共享服务管理页：机器码申请与白名单

管理入口：[http://127.0.0.1:8787/admin](http://127.0.0.1:8787/admin)。服务端和本地桥接都需具备设备认证能力；升级本地 CLI 后仍要对项目执行 install 并重连。

1. 开发者在本地填写自己的 GITLAB_TOKEN，连接共享 MCP 或运行 doctor。客户端自动生成设备身份，提交机器码、设备名称和系统信息；未获批准时提示机器码与“待审批”。
2. 管理员用独立 DEVRELAY_ADMIN_TOKEN 登录管理页，在“设备白名单”查看申请。核对开发者提供的机器码，点击“批准”，可填写使用人、备注和有效期；默认授权 90 天。
3. 开发者重新连接 MCP 并执行 doctor。批准状态由服务器即时检查，不需要复制 Token，也不需要在项目配置中填写机器码。
4. 管理员可修改授权有效期、拒绝申请、禁用设备或重新批准。到期、禁用和拒绝的设备不能继续调用 MCP，重复连接不会自动恢复白名单。

机器码是本机用户所持设备公钥的指纹，不是硬件序列号。设备私钥保存在当前用户目录的 .devrelay/device.json，同一台电脑、同一用户的多个项目共用一个身份；不同电脑或不同系统用户分别申请。不要把该私钥文件复制给其他机器或提交 Git。更换电脑或丢失私钥会生成新机器码，需要重新审批；DEVRELAY_DEVICE_FILE 可在本机环境中指定私密文件位置。

机器码用于识别设备，认证同时验证本机私钥签名和服务器一次性挑战，绑定准确请求及个人 GitLab 身份。只复制机器码不能冒充设备。GitLab PAT 继续由每个人自行维护，后台设备授权不扩大仓库权限。设备申请只发送公钥与设备信息，不提交项目配置、GitLab Token 或设备私钥。

DEVRELAY_ADMIN_TOKEN 仅用于管理员登录，至少 32 字符，不能填机器码，也不下发给普通开发者。会话一小时失效，服务重启后需重新登录。设备申请与授权保存在 DEVRELAY_DATA_DIR/devices.json，应随数据目录备份。跨不可信网络必须使用 HTTPS。

### 旧 Token 客户端兼容

新桥接默认 DEVRELAY_MCP_AUTH_MODE=device，无需显式配置。旧版桥接仍使用 Token；新版如确需兼容，可在本机私密 .env 设置 DEVRELAY_MCP_AUTH_MODE=token，并填写已有 DEVRELAY_MCP_HTTP_TOKEN。该模式要求服务器明确设置 DEVRELAY_TOKEN_AUTH_ENABLED=true；新部署默认关闭 Token 认证。

管理页“兼容 Token 管理”保留旧记录与有效期、撤销操作。兼容认证开启时，有效 Token 客户端仍可连接，不受设备白名单控制，页面会明确提示。迁移全部客户端后设置 DEVRELAY_TOKEN_AUTH_ENABLED=false，一并关闭旧共享和个人 Token 的 MCP 接入。DEVRELAY_LEGACY_TOKEN_ENABLED=false 仅关闭旧共享 Token，不影响仍启用的个人 Token。

### 查看实际部署版本

页面顶部显示包版本、构建标识和部署时间，展开可核对源码完整提交、内容指纹、源码状态、启动时间及 Node.js 版本。缺失信息显示“未提供”；相同包版本不代表相同构建。预发布版本显示“候选版本”，不冒充已审核正式发布。

### 重连并诊断

让 AI 客户端重新加载本项目 MCP，再执行：

```powershell
& $DevRelayCtl doctor --project $ProjectRoot
```

应返回 healthy=true，并核对仓库、分支、releaseMode 与当前选择一致。doctor 会真正启动或连接注册入口并读取项目知识；一次新的诊断连接通过，不代表另一个已断开的原会话自动恢复。安装器自动生成 Codex 的项目注册；其他支持 MCP 的 AI 客户端，应从本机 .codex/config.toml 获取已生成的 command 和 args，按其客户端格式注册同一个项目入口，并加载项目规则。

### 配置 GitLab 云端与提交治理 MR

维护人员先审阅生成文件及 Git diff，核对原生 CI 作业、Runner、变量和分支保护。需要安装器初始化云端规则时，将 configureGitLab 改为 true，用有相应权限的本项目身份重新预览和安装。该阶段可能创建自动化令牌与变量、保护规则和必要分支，应由接入维护人员执行。

常见 CI 变量包括 DEVRELAY_CODE_READ_TOKEN、DEVRELAY_KNOWLEDGE_READ_TOKEN 和受保护环境作用域的 DEVRELAY_AUTOMATION_TOKEN。独立议题仓另有相应读取与写入身份。初始化后的变量可用性仍需用实际流水线验证。

安装器不提交、不推送、不合并项目代码。公开治理文件通过独立接入 MR 合入 integrationBranch；main 模式目标为 main，分支晋级通常为 develop。审阅 flow.json、AI-ENTRY、规则、模板、CI include 和工具副本；私密 .env 与 .runtime 不提交。本机绝对路径的 MCP 注册应按团队规则处理，不要求所有电脑共享同一绝对路径。

main 正式标签保护还需允许经理及授权自动化身份执行相应动作，不能静默放宽既有保护。外部 CI include 的专用自测隔离与门禁依赖，需要在共享模板中配套设置，安装器不会改写远端模板。

## 8 开发者日常使用

### 原型、修复和正式开发

“用示例数据画两版设备列表给我选”进入独立原型。AI 使用 requestType=prototype，无需议题或设计审批。原型入口拒绝分支、提交和交付参数。要把方案接入产品时，再明确提出正式开发需求。

“修复长设备名遮挡操作按钮”属于开发任务。AI 核对知识和代码，提交任务类型、风险、文件清单与理由。返回 light 时，服务生成验证计划 MR，明确修改范围和用例预期，无需等待经理合并计划。应验证长名称下按钮能否操作、正常名称显示是否正确。若使用逐例自测，轻量计划只接受真实 HTTP 或命令用例。需要模拟时先补完整设计审核。

新增功能、范围不明确或超出轻量授权时，按常规流程执行。涉及权限、资金或数据迁移等高风险内容时，完整设计还应写明影响、回退和关联回归。修改过程中超出计划时，沿用原任务与分支补审，再按准确提交重新验证。已打开的轻量计划可在原 MR 上升级。

### 准备议题或聊天任务

普通问答、讨论、解释和只读排查直接回答，不启动开发流程。明确开发任务在 issue=true 时必须有符合标准的议题；issue=false 时可以直接向 AI 描述开发需求，不必创建议题。AI 使用 devrelay_continue_issue 的 task 输入启动并复用工具生成的内部任务身份，关联启用的设计、知识、自测和交付节点；用户不填写内部标识。已有议题仍可继续使用。

启用议题检查时，议题写清需求文档、开发安排、预计完成时间、测试负责人、验收标准、测试环境与需求确认记录，并补充自然语言测试用例。GitLab 侧栏同步设置负责人和截止日期，完成必要分诊，议题保持打开。

测试用例写出前置条件、操作和可观察的预期结果。例如“同一设备重复提交绑定请求时，返回明确的已绑定结果，不产生第二条绑定关系”，比“绑定正常”更便于设计和验证。

可在议题中使用以下结构，并按真实需求填写：

```markdown
## 需求文档
- 需求简介：
- 背景目标：
- 功能要求：

## 开发安排
- 开发者：@实际开发者账号

## 预计完成时间
YYYY-MM-DD

## 测试负责人
@实际测试负责人账号

## 验收标准
- AC-1：可观察的预期结果

## 测试环境
填写测试入口、所需数据和权限，不填写密码。

## 需求确认记录
- 确认人：@实际确认账号
- 日期：YYYY-MM-DD
- 结论：需求已确认，可以进入设计。

## 测试用例
### 用例 正常业务场景
前置条件：
操作：
预期：
### 用例 异常或边界场景
前置条件：
操作：
预期：
```

### 用一句话启动

向已加载项目规则的 AI 说：

```text
开发议题 #123。
先查知识和代码，按实际风险准备验证计划或提交完整设计。
```

正常情况下，用户不填写内部 workId、deliveryId、SHA 或工具参数。AI 自行读取实际版本，给用户报告议题缺项、待审核链接和下一状态。

### 核对知识是否读全

例如，开发“风机运行状态判断”时，先用 `devrelay_load_project_knowledge` 查询相关知识。服务优先选取索引和基础规则，按中英文关键词匹配路径，跟随授权范围内的 Markdown 链接并去重。已知关键文档时可用 `paths` 指定优先读取的路径。

一次默认最多读 24 个文件，`maxFiles` 可设为 1 至 60。每份正文最多 24,000 字符，正文合计最多 192,000 字符。字符上限不等于模型 Token 用量。

若 `coverage.complete` 为假，检查 `omittedFiles`（未读文件）、`coverage.unresolvedLinks`（未跟进的链接）和文件的 `truncated`（正文截断）。例如，阈值规则所在文件尚未读完时，用原 `commitSha` 和该文件的 `filePath` 调用 `devrelay_read_knowledge_file` 补读有效版本，再核对代码与测试。

### 审核设计并继续开发

需要完整设计时，设计 MR 应包含依据、实现思路、关键设计、影响与验证，以及对应议题用例的计划。开启设计审核时，审核人需要在 GitLab 实际合并 MR；只点 Approve 尚未合并，AI 仍会等待。

AI 会话保持运行时，可以等待审核后自动续接；会话已关闭时，需要用户恢复后说“继续议题 #123”。普通实现调整与追问继续当前阶段，业务范围或关键设计变化时再修订相应方案。

`devrelay_wait_for_review` 可等待设计或知识 MR 合并。默认等待 30 秒，`waitSeconds` 可设为 0 至 45 秒。服务先查一次，再按 5 秒间隔复查，剩余时间不足 5 秒时只等剩余时间。设为 0 只查一次。到时仍处于等待阶段，活跃会话可再次调用。服务不会在后台唤醒已关闭的会话。

### 本轮完成后交付

向 AI 说“本轮开发完成，准备交付”。AI 执行真实自测、修复失败项、按当前知识方式更新相关知识、等待已启用的知识审核、准备交付凭证，再提交代码 MR。

代码 MR 由人审核合并。代码或相关知识在证据准备后变化时，重新核对并生成匹配证据；不把旧版本的通过结论直接移给新代码。

### 功能分支同步与异常处理

新任务按 `suggestedSourceBranch` 创建功能分支，续做时复用原分支。由开发者或本地 AI 完成创建和切换。`.devrelay/publish-feature.mjs` 只发布当前功能分支，拒绝直接发布集成分支或正式分支。关闭 `codeReview` 后，完成开发不会自动提交或推送。

获得提交、推送授权后，脚本核对分支、HEAD、远端仓库和指定文件。发现无关文件已暂存时先停止，保留其他改动。脚本获取远端默认分支和目标分支，已有同名远端功能分支时也检查该分支。合并前先预检冲突，安全更新本地主分支并按需合并到当前功能分支。

遇到 `merge_conflicts` 时列出冲突文件和冲突点，等用户决定由谁处理。主分支已分叉或需更新却在其他工作树中使用时也要暂停。不得重置或强推。若返回 `validation_required`，在同步后的工作区重跑受影响的验证，通过后用新的 `expectedHead` 重试。若推送前远端基线再次变化，按 `synchronization_required` 重新同步和验证。

脚本只提交选定的任务文件，推送后核对远端 SHA。确认一致后，AI 将 `sourceBranch` 和 `codeCommitSha` 传回 `devrelay_continue_issue`。以线上 MR 链接和匹配的提交核对交付结果。

### 研发阶段速查

查看 `devrelay_continue_issue` 返回的 `stage` 和 `nextAction`。若返回 `nextTool` 和 `nextArguments`，AI 可据此继续调用。项目开关、风险分级与已有证据决定下一步，表中各行无需逐一经过。

| 阶段 | 当前含义与下一步 |
| --- | --- |
| `needs_issue_information` | 缺少议题或必填信息。按 missing 补齐实际缺项。 |
| `needs_task_information` | 未绑定议题且缺少聊天任务。提供原始需求。 |
| `prepare_design` | 准备完整设计。若有修订原因，沿用原任务补充方案。 |
| `prepare_verification_plan` | 准备验证计划，明确范围和适用用例。 |
| `awaiting_design_merge` | 设计 MR 待合并。查看审核链接，等待合并。 |
| `implement_and_self_test` | 继续开发与本地验证，交付时再核对提交版本。 |
| `local_work_only` | 已关闭代码审核。仅在本地开发和验证。 |
| `publish_feature_branch` | 需要准确的远端提交。按授权同步并推送功能分支。 |
| `execute_issue_cases` | 启动或查询专用自测，核实当前提交的用例结果。 |
| `update_knowledge` | 核对有效知识，提交受影响的文档变更。 |
| `awaiting_knowledge_merge` | 知识 MR 待合并，继续等待审核。 |
| `prepare_delivery_evidence` | 绑定当前提交、设计、自测和知识依据，准备交付凭证。 |
| `ready_for_code_mr` | 凭证已匹配，调用 devrelay_submit_code_mr 创建或更新代码 MR。 |

`awaiting_code_review` 由 `devrelay_submit_code_mr` 返回。打开返回的 MR 链接核对提交和流水线，等待人工审核合并。普通讨论（`discussion`）、独立原型（`prototype`）和全部节点关闭（`workflow_disabled`）均不启动正式开发流程。

## 9 自测和知识报告在哪里

逐例自测与普通 CI 测试各有用途。普通 CI 成功不能替代议题用例执行；人工 QA 也不由自测报告代替。

AI 按项目实际技术栈准备 .devrelay/self-test-execution.json 和必要脚本，在授权推送功能分支后启动 devrelay-self-test 专用流水线。开发者通常不需要手写其内部字段。缺少运行环境、账号或真实执行条件时，报告 blocked；实际结果不符则报告 failed 并修复重测。

报告主要在功能分支自测流水线 devrelay-self-test 作业的 devrelay-self-test/ 产物、知识仓任务历史中的自测材料，以及代码 MR 附带链接中查看。用例说明、实际结果、代码 SHA、作业和证据应互相对应。

长期知识放入项目知识目录；测试日志与单次执行次数放任务历史。knowledgeRead、设计上下文、索引及链接推荐均排除 tasks/ 正文；只有用户明确要求查历史时，才独立查询指定历史，不混入当前知识或当作业务规则。

自动整理知识的固定要求：文档和代码注释只描述已确认的当前状态，不记 AI 修改历史；临时开发拆分（如 phase1–phase5）不进入长期文档；新决策生效后原位替换并清除作废决策，只保留当前决定与原因；尚未确认的实现偏差不能写成新的业务规则。项目模板和自定义提示词不能覆盖这些要求。内置模式维护统一知识分类和导航，自定义模式按团队模板，提示词模式按现有文档规则。未经合并的知识候选不能冒充已生效知识。

## 10 测试负责人交测与退回

功能 MR 合入 integrationBranch 后，等待配置的原生 CI 作业和 devrelay-handoff 成功。查看其 test-delivery.md 与 devrelay-handoff.json，核对功能范围、完整提交、流水线 ID、环境、产物和回归说明。

在 main Release 模式下，同时核对本轮 Beta，例如 v1.2.3-beta.p5420.g739c551aeabc。测试人员必须针对这轮指定对象完成实际测试，不凭分支名称或“最近一次看起来正常”替代。

实际通过后，由配置中的 QA 账号手动执行 devrelay-accept。需要退回时，在 devrelay-reject 的手动运行界面填写 TEST_FINDINGS，说明失败用例、实际表现和必要证据，再执行退回作业。结果与详情在 devrelay-acceptance* 产物及相关议题记录中查看。

同一轮相反结论不能覆盖。误点退回、修复后重测或同一 SHA 重新验收，应启动新的集成分支流水线，形成新交测轮次；不要用 Retry 旧验收作业改写旧结论。

## 11 项目经理正式发版

### main 交测和 GitLab Release 模式

1. 查看已验收轮次的交测资料，确认 Beta、建议正式版本、完整 SHA、QA 结论和当前策略一致。
2. 进入 GitLab 项目的“部署 → 发布”，选择创建新发布。菜单位置会随 GitLab 版本略有不同。
3. 新建建议的正式标签，例如 v1.2.3；标签来源选择已验收 Beta 标签，或同一个完整 SHA。不要选择已经继续前进的 main 分支头。
4. 由配置中的经理账号填写发布标题与说明并创建。不要用已存在标签补建 Release 来期待重新触发标签流水线。
5. 等待正式标签流水线的 devrelay-release-gate 通过，再等待项目配置的原生发布作业与 devrelay-publish 成功。
6. 核对 Release 中补充的功能范围、文件变化、上一正式版本与差异链接，并确认原生部署环境的实际状态。

main 模式不生成 develop 到 main 的二次发布 MR，也不使用 devrelay-release-batch 作为发版入口。Release 页面已有记录不代表部署成功。publish.afterJobs 为空时，该入口只做版本验证和发布追溯，不自动增加业务部署。

Beta 的 p 后数字标识测试流水线，g 后是提交短 Hash；完整提交在记录中保留。同轮 Retry 复用 Beta，新流水线产生新轮次。若正式版本已被其他发布推进，以当前工具给出的版本及新证据重新核对，不手工移动旧 Beta 或覆盖正式标签。

### develop 到 main 分支晋级模式

经理在最新已验收的 develop 流水线手动执行 devrelay-release-batch，冻结待发布变更并分配批次版本，再审核生成的发布 MR 到 main。不要手工创建普通 develop → main MR 代替发布批次：普通 MR 缺少冻结代码、验收与版本凭证，会被发布门禁拒绝。main 流水线执行项目发布流程，最后查看 release-notes.md 与 devrelay-release.json。

发布批次与版本差异清单遇到 GitLab 大文件差异折叠、截断或比较超时时，按两端准确提交读取完整仓库文件树，核对文件对象、权限模式及子模块版本；文件树无法完整读取时中止发布，不把缺失清单当作无变化。

测试通过只记录 QA 结论，不自动代替经理发起批次。同批次重试复用版本，新增集成代码留到下一批；现有服务级发布规则继续由项目原生 CI 管理。

## 12 升级与换电脑

先升级全局 CLI 到目标版本，再对同一 ConfigFile 运行 validate、安装预览和 install，重连 MCP 并运行 doctor。共享模式还需核对公司 MCP 的实际运行版本；项目云端则需要治理 MR 更新 CI 工具副本，三者分别验证。

自定义模板可以直接引用 .md 文件或目录。旧内联配置继续兼容；无需为了升级强制迁移模板。被人工修改的托管文件会拒绝覆盖，应先合并差异，不删除目录重装来绕开保护。

换电脑后重新检出代码、安装 CLI、取得公开安装配置与模板源，调整 projectRoot 和本机注册，填写本人 .env 后安装、重连及 doctor。不要复制其他开发者的 PAT；个人绝对模板路径也需要本机能实际访问。

运行时与依赖缓存保存在目标项目盘，相同内容指纹可复用。历史运行时可能被其他会话使用；清理前先关闭引用它的会话并保留当前与回退版本。日常升级不会自动轮换既有云端令牌；只有维护人员明确轮换时使用 install --refresh-cloud。

## 13 常见问题与处理

| 现象 | 处理方式 |
| --- | --- |
| 提示交互引导需要终端 | 在真实 PowerShell 运行 setup 或 configure；AI 脚本用 init --non-interactive |
| 只填了 JSON 仍不能用 | 完成 validate、install、本人认证、重连、doctor，并检查云端治理合入 |
| 401 或 403 | 先核对设备审批状态及有效期，再检查本人 GitLab PAT 到期时间、api 范围与仓库权限 |
| 仓库找不到 | 核对 GitLab 实例、仓库完整路径和本人访问权限，不能用文件夹名代替仓库路径 |
| 模板路径不存在 | 相对路径以 projectRoot 为准，确认源文件真实存在且为 .md |
| 目录没有模板 | 确认包含非隐藏 .md 文件；Word、PDF 不直接导入 |
| Duplicate knowledge template paths | 检查单文件同名、多个目录内部同名，大小写不同也算重名 |
| 共享上下文过大 | 缩短模板或提示词，把大篇说明移到知识仓文档引用 |
| 提示 User changed managed file | 保留人工修改，比较差异后合并，不强制覆盖 |
| Transport closed 或旧版本工具 | 重连原客户端，检查实际注册路径，运行 doctor 并核对共享服务版本 |
| 原生作业缺失或 skipped | 核对 afterJobs、原 CI rules、include 与当前分支或正式标签条件 |
| 自测 blocked 或 failed | 查看逐例报告，补齐真实环境或修复结果后重跑，不手工补写 passed |
| 小修复仍要求完整设计 | 核对 taskRouting、风险依据、敏感词和实际变更文件。若需模拟、发生删除或重命名、比较不完整，按完整流程补审 |
| 设计已批准但 AI 仍在等待 | 查看 MR 是否实际合并，以及批准的是否是当前设计版本 |
| 准备交付时目标分支前进 | 更新基线并重新核对受影响测试、知识与交付凭证 |
| 验收相反结论冲突 | 保留原轮次，启动新流水线重新交测 |
| main 模式没有发布 MR | 正常；经理从 GitLab Release 入口创建新正式发布 |
| Release 已出现但门禁失败 | 查看标签流水线首个失败项；不能据发布页面记录声称部署成功 |

## 14 完成判断和命令速查

接入完成需要本地配置有效、模板正确、本人认证可用、doctor 实际通过、公开治理 MR 合入、原生 CI 与 DevRelay 节点实际运行，并至少验证一轮符合所选模式的交付。业务正式发布还需对应经理操作与原生发布成功。

| 目的 | 命令 |
| --- | --- |
| 首次填写 | devrelay init --project 项目目录 --output 配置文件 |
| 修改已有配置 | devrelay configure --config 配置文件 |
| 查看填写说明 | devrelay guide --config 配置文件 |
| 本地校验 | devrelay validate --config 配置文件 |
| 安装预览 | devrelay install --config 配置文件 --preview |
| 安装或升级项目 | devrelay install --config 配置文件 |
| 实际连接诊断 | devrelay doctor --project 项目目录 |

在本文 PowerShell 变量示例中，短命令 devrelay 对应 & $DevRelayCtl。本机服务示例为 http://127.0.0.1:8787/mcp；健康接口为 http://127.0.0.1:8787/health，管理页为 http://127.0.0.1:8787/admin。服务版本、项目本地配置、云端提交与业务发布状态应分别核对。
