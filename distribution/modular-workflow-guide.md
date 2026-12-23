# 按项目配置流程：节点、发布模式和知识产出

配套说明见[整体方案](solution-guide.md) · [安装使用](install-use-guide.md)。新增 main 末尾交付汇总按钮；正式发版仍由经理操作。

适用工作流 v2。项目分支模式保持独立，现有项目未配置 workflow 时保留原行为。新配置模板列出全部节点并默认开启。

## 1. 节点可以单独开关

安装输入的 settings 中增加 workflow。安装后的权威配置仍是 `.devrelay/flow.json`：

```json
{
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
  }
}
```

- issue：控制开发任务的议题前置检查。开启时必须有关联合规议题，缺失或不合规时暂停；关闭时可保留已有议题，也可直接用聊天任务启动，由内部任务标识关联设计、知识、自测和代码 MR，不强制创建 GitLab 议题。
- knowledgeRead：设计前自动读取中央知识；关闭不再自动装载。项目本地规范仍适用。
- design：产出完整设计。关闭后只保留内部工作/用例计划记录，不强制完整方案。
- designApproval：等待人工审核合并设计；关闭后使用绑定版本的计划，不等待，也不宣称审核通过。
- selfTest：实际执行议题用例并核验证据；关闭后报告“未执行/跳过”，不伪造通过。
- knowledgeUpdate：更新相关知识；关闭后交付记录说明跳过。
- knowledgeApproval：等待知识 MR 合并。关闭后不等待，文档候选可随本次交付追溯；未合并内容仍标记待审核，不冒充已生效知识。
- codeReview：DevRelay 在代码 MR 上校验设计、知识和交付证据。关闭仅取消这个自动门禁，GitLab 的人工合并、保护及审批规则继续由项目管理；不会自动合并。
- handoff：核对原 CI 关键作业、生成交测说明。关闭但保留 release 时，仅保存内部候选版本清单，明确交测已跳过。
- acceptance：由测试人员记录通过/退回。关闭后发布清单标注跳过，不生成一个假的通过记录。
- release：DevRelay 版本与发布追溯节点；关闭不改项目原有发布作业。

关闭 design 会连带跳过 designApproval；关闭 knowledgeUpdate 会连带跳过 knowledgeApproval；关闭 handoff 会连带跳过 acceptance。不必为缺失前置节点重新打开它们。

代码/知识访问权限、准确 SHA、路径校验和不泄露凭据属于基础校验。节点关闭不改变这些条件，也不等于授予额外 GitLab 权限。

每份新交付保存当时的节点策略和配置摘要。配置变化后准备新的当前交付证据；旧交付保留原记录，不被新开关改写成“通过”。配置变化随治理 MR 审核进入项目，重新 install 后本地和云端都使用该版本。

### 普通问答与聊天开发任务

先判断请求意图，再应用节点开关。普通问答、讨论、解释和只读排查直接回答，不创建开发任务、设计或知识 MR；即使 issue、design 和 knowledgeUpdate 开启也如此。明确的开发指令按启用节点推进，普通续聊复用当前任务，实质需求变化才更新设计。

issue=false 且没有议题时，AI 调用 devrelay_continue_issue，传 task={title,description}，工具生成内部 task.id。AI 在后续设计、自测、知识、交付和代码 MR 调用中保留并复用完整 task，不让用户填写内部编号。设计和知识审核分别由 designApproval、knowledgeApproval 控制。无议题任务的云端交测和验收反馈记录在关联代码 MR；议题交付工具 devrelay_create_issue_delivery 和 devrelay_record_test_result 仍仅处理议题。CI/CD 依赖由既有节点实现决定。

### 原型与任务分级

为什么原型独立、修复仍保留自测和代码审核，以及如何评价分级效果，见[分级设计依据与原始资料](solution-guide.md#任务分级的设计依据)。

“画两版设备列表供讨论”属于原型探索。AI 用 `requestType=prototype` 进入独立原型，使用示例数据迭代画面或交互，无需议题、设计 MR、交付或发布。把原型接入产品、修改业务代码时重新走开发入口。原型入口拒绝携带推送分支、提交或交付请求。它负责流程分流，不能隔离本地文件系统。

工作流 v2 可在 `settings.workflow` 保留原有节点与发布模式，按项目添加以下字段。省略 `taskRouting` 沿用原开发流程。也可在 `devrelay configure` 中填写轻量范围和高风险路径，轻量范围填 `-` 关闭分级。

```json
{
  "taskRouting": {
    "lowRiskPaths": ["web/styles/", "web/i18n/zh.json", "tests/labels/"],
    "highRiskPaths": ["web/styles/access/", "services/accounts/"]
  }
}
```

目录以 `/` 结尾，其他路径按文件名精确匹配，均相对代码仓根目录，不支持通配符。高风险范围优先。轻量范围仅配置团队允许免完整设计和设计审批的文件。启用分级要求项目打开 design、designApproval、selfTest 和 codeReview。issue、知识、交测、验收和发布仍按项目开关控制。issue 开启时，小修复也需要合规议题。已有项目更新服务和项目内 CI 后，按本页安装步骤让配置生效。

| 场景 | 执行方式 |
| --- | --- |
| 文案、样式、局部修复 | AI 确认低风险并给出依据，所有预期文件在允许范围内，才可进入 light。工具在知识仓创建或更新简短验证计划 MR，固定验收范围及用例预期。无需编写完整设计或等待经理合并计划。真实自测、知识核对、交付凭证和人工代码审核仍保留。 |
| 新功能、范围不清或超出允许范围 | standard 按项目走完整设计与审核。 |
| 权限、支付、迁移等敏感变更 | high 走完整设计与审核，设计写明影响、回退与回归范围。代码 MR 和交测记录标明级别。 |

AI 根据需求、当前有效知识与代码为 `devrelay_continue_issue` 提供 `assessment`，用户无需填写。服务结合类型、风险、路径和敏感词判断，无法仅凭路径识别所有业务风险。缺少评估时按常规或高风险处理。轻量任务的 `devrelay_prepare_task_plan` 使用返回的评估，传入 scope 及适用的 casePlans，可省略 designMarkdown。需要 mock 模拟时，改为常规开发并提交完整设计审核。没有知识变化时，直接在交付材料中提供核对依据和已审核文件摘要。有变化时仍按要求更新知识。

预期路径应包含测试脚本和会修改的自测配方。推送后服务通过 GitLab 比较目标基线与实际提交，MR 检查还核对变更清单。越界、删除、重命名或无法完整比较时，轻量凭证不能放行。范围扩大后复用当前任务和功能分支，补完整设计并重新核对受影响的证据。升级仍打开的计划时复用该 MR，指定经理审核。配置变更后旧轻量凭证不能用于新的当前交付。

## 2. main 交测，GitLab Release 正式发布

这就是“把原 develop 的交测职责放到 main，正式发布由经理点 GitLab 发布”的模式：

```json
{
  "integrationBranch": "main",
  "releaseBranch": "main",
  "autoMergeTesting": false,
  "workflow": {"releaseMode": "gitlab-release"},
  "releaseVersion": {"prefix": "v", "initial": "0.1.0", "bump": "patch"}
}
```

配合 existing-ci 使用，完整初始模板为 `distribution/devrelay.main-release.example.json`。安装引导可选择发布模式，节点默认全部开启。

```mermaid
flowchart TD
  A[议题与知识] --> B[设计及审核]
  B --> C[分步开发与真实自测]
  C --> D[知识更新及审核]
  D --> E[人工审核代码 MR 合入 main]
  E --> F[项目原 CI/CD 交测]
  F --> G[Beta 版本 + 流水线轮次 + 提交 Hash]
  G --> H[人工测试通过]
  H --> I[经理在 GitLab 发布页创建正式 Release]
  I --> J[发布门禁核对经理、版本和测试]
  J --> K[原项目发布作业]
  K --> L[自动补充功能、文件变化和上一版差异]
```

省略的模块按项目开关跳过；正式 Release 的创建者仍需是配置中的项目经理。没有 develop→main 的发布 MR，也不把功能代码直接 push 到 main；功能代码仍经 MR 人工合并。

### Beta 版本如何生成

每轮 main 交测产生例如：`v0.1.5-beta.p5420.g739c551aeabc`。

- `v0.1.5`：按当前正式版本及 initial/bump 计算的下一正式版本。
- `beta`：预发布标识。
- `p5420`：本次测试流水线，每次新轮次不同。
- `g739c551aeabc`：准确代码提交的前 12 位；记录里仍保留完整 SHA。

同轮 Retry 保留同一 Beta 标识，不能把一次重试冒充另一轮测试；新流水线即使 SHA 相同，也得到独立 Beta 版本。误点退回后创建新流水线，不覆盖旧结论。

Beta 标签只用于固定交测对象，不触发正式部署。下一轮代码或知识改动重新自测/交测，原验收不会自动转移。

### 经理在发布页怎么点

1. 查看本轮 `devrelay-handoff` 产物或议题记录中的 Beta 版本、建议正式版本、完整 SHA 和测试结论。
2. GitLab → 部署 → 发布 → 创建新发布。
3. **新建**建议的正式标签，例如 `v0.1.5`，来源选择已验收的 Beta 标签（或同一完整 SHA），不要随手选已经前进的 main。
4. 填写发布标题/说明，由配置中的经理账号创建 Release。不使用已存在的标签来“补建 Release”，因为那不会重新触发标签流水线。
5. 正式标签流水线中的 `devrelay-release-gate` 校验 Release 的真实创建者、提交、Beta 清单、完整测试流水线及已启用的验收结果，再放行项目原生发布作业。
6. `devrelay-publish` 在原发布检查点完成后补充功能清单、文件变化和上一正式版本比较，保留经理原先填写的说明。

GitLab 点击创建 Release 会先显示该条记录；它不等于发布部署已成功。必须等对应标签流水线门禁和原生发布作业通过。门禁失败时查看首个错误，不能仅因发布页已有一条记录就视作正式部署完成。

项目原 CI 的发布作业需要支持所选择的正式标签规则。DevRelay 不把业务部署命令搬到自己服务中，也不会把原来只监听 `某服务/vX.Y.Z` 的作业擅自改成全生态部署。按项目需求映射 `ciAdapter.checkpoints.publish.afterJobs`。

整批正式标签流水线默认只运行这些显式发布作业及其 needs/dependencies；其他本地原生作业在整批正式标签下跳过，普通分支及原服务级标签规则保持原用法。publish.afterJobs 为空时，这个入口只验证已交测版本并记录正式发布，不启动额外业务部署。这样不会把原服务级标签校验误用于整批标签。发布作业本身仍须支持对应正式标签；不是通过填写作业名就能改写它的运行条件。

普通原生作业会按原阶段顺序等待 `.pre` 发布门禁。原来带 needs 的本地作业增加可选门禁依赖，保留既有依赖及产物。远程 include 中自己声明了 needs 的发布作业，需在共享模板中接入同名发布门禁，避免绕过；安装器不能改写外部模板。GitLab 的标签/主分支保护及审批规则仍需正确配置。

### 原模式继续可用

`workflow.releaseMode=branch-promotion`：功能 MR → develop 交测 → QA → 经理 devrelay-release-batch → 审核发布 MR 到 main → 发布。integrationBranch/releaseBranch 仍必须不同。未设置 workflow 的老项目保持这个模式，不自动改分支。

## 3. 知识产出不用固定模板

三种方式均遵守 `.devrelay/knowledge-rules.md` 和工具固定返回的 `flowPolicy.knowledgeStandards`，模板与提示词不能覆盖：文档和代码注释只描述已确认的当前状态，不写 AI 修改历史、临时开发阶段或失效决策；未确认的实现偏差不得写成业务规则。新决策替代旧决策时原位更新并清除旧规则。任务历史仅用于审计和流程凭证校验，不进入 AI 知识读取、推荐或后续需求判断；每个新需求先刷新最新有效知识，再核对代码和测试。

三种方式都不改变所配置的知识审核、代码绑定和读取权限。提示词是知识编写要求，不能覆盖工具权限、测试或版本校验。

内置规范：

```json
{"knowledgeOutput":{"mode":"builtin"}}
```

使用原有统一结构及索引规则。

自定义模板：直接填写已有 Markdown 文件的路径，不用把正文转成 JSON。

在安装配置的 settings 中填写：

```json
{
  "knowledgeOutput": {
    "mode": "templates",
    "templates": ["docs/知识模板/功能.md", "docs/知识模板/接口.md"]
  }
}
```

也可以只填一个目录：

```json
{"knowledgeOutput":{"mode":"templates","templates":["docs/知识模板"]}}
```

把模板当普通 .md 文件编辑、保存即可。运行 `devrelay configure --config <配置文件>`，选择 templates 后，向导直接询问文件或目录路径，多个路径用逗号分隔。

- 相对路径以目标项目根目录（`projectRoot`）为准；支持绝对路径和带空格、中文的路径。JSON 中 Windows 路径建议用 `/`。
- 单个文件按文件名安装；目录递归读取 .md 文件，保留目录内的相对层级，跳过隐藏项和其他格式。最多 30 个模板，每个不超过 100000 字符；文件不存在、目录无模板或安装路径重名时，validate 和安装预览会报错。
- 模板安装到 `.devrelay/knowledge-templates/`，AI 按项目模板更新知识，不自动套内置目录/索引。
- 安装器在本地读取文件，把正文快照写入 `flow.json` 和 `knowledge-output.json`，共享 MCP 无需访问本机路径。源文件修改后重新运行 validate、install --preview、install 并重连 MCP；治理变更通过 MR 审核。
- 旧版 `{path, content}` 配置继续兼容，无需迁移。共享服务请求配置仍有体积限制，模板保持简洁，大篇项目资料用已有代码/知识仓文档引用。

只有提示词：

```json
{
  "knowledgeOutput": {
    "mode":"prompt",
    "prompt":"沿用项目现有文档，只增量更新本轮变化的业务规则、接口、已有实现和跨模块副作用。给出实际代码位置及关联回归，不新建无价值文档。"
  }
}
```

新安装不生成内置知识模板；AI 从工具上下文及 `.devrelay/knowledge-output.json` 读取提示词。升级切换方式后旧模板可能保留为历史文件，以 knowledge-output.json 当前模式为准，不继续强制它们。

## 4. 修改和生效

修改原安装输入（如 devrelay.config.json）的 settings，或运行 `devrelay configure --config <配置文件>`。引导会显示发布模式、需要关闭的节点及知识产出方式。

依次运行 validate、install --preview、install，再重连 MCP。生成的公开治理变更通过 MR 人工合入项目；旧的 `.devrelay/.env` 原样保留。不要只修改安装输入却遗漏更新 flow.json 和项目 CI 副本。

单容器 runner-docker 也支持节点开关；GitLab Release/main 单分支模式使用 existing-ci，让原生部署保持原项目归属。自动化初始化对 main 模式的版本标签增加 Maintainer 创建保护；已有保护不一致会要求明确处理，不静默放宽权限。

新功能必须同时更新实际运行的公司 MCP 和安装到项目中的 CI 副本。只升级 CLI、不重新安装项目或更新共享服务，不能算新模式已经生效。

## 5. 议题标题用于分支与合并记录

新建议题功能分支由 devrelay_continue_issue 返回 suggestedSourceBranch，例如 feature/issue-42-图纸管理支持拖拽上传。AI 创建分支时采用该建议；普通续聊复用当前议题分支，不自动改名已经推送的分支。

自动创建的设计、知识、交付分支保留类型、议题编号及标题，尾部身份用于隔离项目、工作轮次和证据版本。相应 MR 与自动文档提交使用“设计 #42 图纸管理支持拖拽上传”“知识更新 #42 图纸管理支持拖拽上传”“交付与自测 #42 图纸管理支持拖拽上传”。只有非默认工作轮次会附加轮次名，不再只显示 default 或 Hash。

分支保留中文，空白及 Git 不允许的字符转为连字符，过长标题截短；完整议题名仍用于 MR 展示。旧 Hash 分支通过既有身份标记续接，更新时修正仍打开的 MR 标题，已经合并的历史记录不改写。新合并建议沿用可读 MR 标题；最终合并提交文字由 GitLab 项目模板和审核人决定。

## 6. 开发完成后自动提交推送并创建线上 MR

仅在 codeReview 已开启、提交推送已获授权，且用户要求交付或约定实现完成时，当前 AI 调用 devrelay_continue_issue，传 deliveryRequested=true。尚未提供准确提交时返回 publish_feature_branch，要求在本地选择本议题文件、提交到当前功能分支、推送并验证远端 SHA；普通续聊继续实现，不自动提交半成品。

安装器生成 .devrelay/publish-feature.mjs，供 AI 在开发电脑执行。脚本检查当前分支、预期 HEAD、代码仓映射、选择的文件与暂存区，防止提交无关暂存、私密文件或推送集成/发布分支；推送失败不会报告完成，重试可复用已有提交。共享服务没有本地工作区，不能代替本机 Git 操作；旧项目缺少脚本时，AI 按相同要求使用 Git 即可继续。

拿到 sourceBranch 和远端 codeCommitSha 后，AI 继续启用的真实自测、知识审核和交付凭证。ready_for_code_mr 返回 devrelay_submit_code_mr 的参数及 expectedCodeCommitSha；工具核对远端分支，创建或更新目标为 integrationBranch 的线上 MR。main 模式直接以 main 为审核目标，不开启自动合并。最终必须返回真实 MR 链接与提交版本，不能停在“本地测试通过”“已推送”或只生成描述。

已授权的功能提交、推送和 MR 创建无需用户逐项重复指挥。用户明确要求仅本地修改或权限确实缺失时保留该限制并报告具体阻塞。云端未合入治理、缺真实用例证据、审核未通过、冲突或认证失败不能通过绕开工具门禁伪装完成。

## 提交与冲突处理

全部 workflow.nodes 关闭时，直接按用户要求进行本地开发或讨论，不启动 DevRelay，不创建远端任务、设计、知识或交付凭证，不自动 Git 提交、推送或创建 MR。codeReview=false 时不因实现完成触发自动代码提交、推送、交付凭证或代码 MR；用户另外明确要求提交时，按该次授权执行 Git，不恢复已关闭流程。

每次提交推送前，先 fetch 远端默认主分支与目标分支，安全快进本地主分支，再将最新远端基线合并进当前功能分支。保留无关改动，不重置或强推。发现任何冲突立即停止，向用户列出冲突文件和冲突点，询问由人工处理还是授权 AI 处理；得到明确决定前不得自行解决、提交或推送。同步改变代码后重新运行受影响验证，通过后才能提交推送。

代码 MR 与对应提交使用 Conventional Commits 前缀：新增功能 feat:、缺陷修复 fix:；标题已给出 refactor:/perf:/chore: 等合法类型时保留其类型和作用域。缺陷标签或明确修复需求使用 fix:，不确定时由 AI 按本次实际变更判断并在任务标题写明。设计和知识 MR 使用 docs:，交付与自测记录使用 test:，发布 MR 使用 release:。前缀后保留议题编号/任务及可读标题，不重复前缀，不改写已合并历史。
