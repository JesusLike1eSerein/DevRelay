# DevRelay 安装使用说明

适用工作流 v2。完整方案见 [完整方案说明](solution-guide.md)。本说明先给 main/Release 模式的日常路径；原 develop 模式的命令见 [详细手册](../安装与使用手册.md)。

## 1. 准备安装源与凭据

使用远端默认分支的已审核安装源，先 fetch 并记录实际提交 SHA；明确使用 rc 候选时，记录候选 tag/SHA，不能将本机目录或未合入候选称为远端正式版。安装器生成的 bundle 保存来源提交、脏状态及各模块 SHA256。

本机需要 Node >=22.12、Git 和已有首提交的目标仓。共享 MCP 和目标 GitLab 需可访问。公开设置不含令牌；个人令牌放目标项目忽略的 .devrelay/.env，CI 用目标项目 masked/protected 变量。

## 2. 完整研发流程接入

复制 [main 模式配置](devrelay.main-release.example.json)，填写本项目代码仓、议题仓、知识仓、经理、测试负责人和原 CI 检查点。默认节点全开，可按 [模块化说明](modular-workflow-guide.md) 关闭。

在工具安装源根目录运行，先预览，再应用：

~~~powershell
node scripts/install-project.mjs --full-flow --project-root <目标仓> --settings <公开配置.json>
node scripts/install-project.mjs --full-flow --project-root <目标仓> --settings <公开配置.json> --apply --cloud
~~~

--cloud 配置目标 GitLab；生成文件仍需作为治理 MR 审核合入。已有原 CI 的项目使用 existing-ci 映射，不能把生成的演示部署当成业务生产部署。安装后的本地权威配置为 .devrelay/flow.json。

### 自定义知识模板用文件

把模板写在普通 Markdown 文件里，不用在 JSON 中嵌套多段 content：

~~~json
{
  "knowledgeOutput": {
    "mode": "templates",
    "templates": ["docs/knowledge-templates"]
  }
}
~~~

目录内可放 feature.md、api.md 等文件，也可在 templates 数组逐一选择文件路径。路径与当前安装器支持字段详见 [模板配置](modular-workflow-guide.md)。修改模板文件后重新安装以冻结本次模板内容；目录不是运行时任意文件读取入口。

## 3. 已有 CI 只补末尾汇总按钮

这种方式适合 自行管理发布版本和部署的项目，不要求先安装全部流程。公开设置至少包括：

~~~json
{
  "gitlabUrl": "https://gitlab.example.com",
  "codeRepository": "group/project",
  "integrationBranch": "main",
  "projectManagers": ["manager"],
  "releaseVersion": {"prefix": "v", "initial": "0.1.0", "bump": "patch"}
}
~~~

在工具根目录运行：

~~~powershell
node scripts/install-delivery-summary.mjs --project-root <目标仓> --settings <公开配置.json> --runtime-image <已有Node22且含Git的CI镜像>
node scripts/install-delivery-summary.mjs --project-root <目标仓> --settings <公开配置.json> --runtime-image <已有Node22且含Git的CI镜像> --apply
~~~

输出 ci/devrelay-summary/ 的公开配置、只读 runner、固定文件哈希和 pipeline.yml，在根 CI 加 local include。它保留原 stages/jobs/version/deploy，只增加 .post 手动任务。

多服务仓可追加 --candidate-script <仓内脚本.sh>，脚本须只读推导版本并输出 delivery-candidate-versions.json，形如 [{"service":"ops-ui","version":"0.5.0-beta.p5420.g739c551aeabc"}]。候选文件路径通过环境变量传给 runner。SampleApp 的脚本调用现有注册表/版本脚本，不另存 VERSION。

单服务仓配置 releaseVersion 后，按远端正式 tag 推导 beta。未提供候选版本策略时，报告仅有 delivery-p<管线>.g<SHA> 候选交付编号，并明确提示它不是业务版本。

CI 凭据优先级：DEVRELAY_SUMMARY_TOKEN → DEVRELAY_AUTOMATION_TOKEN → GL_MR_TOKEN。须具备读取目标项目、成员、议题、MR、管线和工件的 API 权限。只读汇总不需要发布/仓库写权限。不要把 CI_JOB_TOKEN 当作覆盖全部读取 API 的凭据。

将生成配置与脚本提交推送到带任务标题的功能分支，创建目标为 main 的 MR，由审核人合入。共享 MCP 升级不会替代这个步骤。

## 4. 日常开发与自动交付

独立原型仅用于试验页面和交互，不启动研发交付。进入产品代码实现时再按项目配置分级。配置和验证规则见[原型与任务分级](modular-workflow-guide.md#原型与任务分级)，取舍与参考资料见[分级设计依据与原始资料](solution-guide.md#任务分级的设计依据)。

普通问答、讨论和只读排查直接回答，不启动设计或知识沉淀。开发任务在 issue=true 时告诉 AI 议题号及任务目标，缺议题或不合规时暂停；issue=false 时可直接描述聊天开发任务，由 AI 保留内部任务身份，不要求创建议题。AI 应完成启用节点后自动走 delivery 阶段：选择本任务文件、创建可读提交、推送功能分支、核对远端 SHA，再创建线上代码 MR。AI 不应停在“本地写完”或“只推分支”。

需要排障时可以运行安装源的 publish-feature.mjs（输入由 AI 根据任务填写）：

~~~powershell
node scripts/publish-feature.mjs --root <目标仓> --issue <议题号> --branch <当前功能分支> --expected-head <已核对HEAD> --message <含议题主题的提交标题> --path <本任务文件>
~~~

无议题聊天任务将 --issue 替换为 --task <工具返回的完整task JSON>，内部参数由 AI 保留。多个文件重复 --path；不要选目录或凭据文件。命令返回下一工具和参数，AI 继续准备证据并调用 devrelay_submit_code_mr，直到报告实际 MR URL。分支名包含议题编号和标题；MR/合并记录标题写实际功能。

## 5. 经理如何整理交付包

1. 打开 GitLab → CI/CD → Pipelines，选择最新 main 提交的管线。
2. 等前置检查完成，在最右侧/末尾 .post 阶段找到 devrelay-release-summary，点击播放。GitLab 可能折叠该阶段，展开任务列表即可查看。
3. 成功后打开该 job → Browse/Download artifacts，下载 delivery-summary/ 目录或整包。
4. 先看 summary.md，再审阅 requirements.md、merge-requests.md、documents/ 和 summary.json。测试、产物状态与风险缺项均在汇总中。
5. 正式发布仍由经理进入项目原发布入口执行。汇总按钮不会创建 Release/tag、构建镜像或部署。

默认首次覆盖全部历史；随后只整理上一次成功汇总到本次的增量。重复同一提交会复用原范围，失败/取消不会推进基线。不要删除成功汇总任务的工件，它是下一次汇总的范围记录。

## 6. 常见问题、升级与回滚

| 现象 | 检查与处理 |
|---|---|
| 看不到按钮 | 确认接入 MR 已人工合入、查看的是合入后的新 main 管线；MR/功能分支/tag 管线不显示 |
| 点击被拒绝 | 使用配置的项目经理账号，并具备 Maintainer/Owner 权限；不是修改环境变量冒充操作者 |
| main advanced | 打开最新 main 管线再点，不在旧提交整理新版本 |
| previous artifact unavailable | 恢复上一次成功 summary job 的工件/访问权限后重试；不要删记录后伪装首次 |
| full history required | 保留 job 的 GIT_DEPTH=0；检查 runner 是否仍留浅历史 |
| 缺需求或设计 | 在 MR/议题中补正确引用、把文档随代码审核；历史缺项不会被自动编造 |
| 版本查询失败 | 修复目标仓远端访问，不按无 tag/0.1.0 兜底 |

工具升级和业务 CI bundle 升级是两步。使用新的审核源重跑安装器后检查 diff、哈希、GitLab lint，并通过治理 MR 更新。窄接入器会重新写自己的目录，升级前先检查这些文件有无项目自定义修改并备份；不要覆盖他人改动。

回滚只需在审核 MR 中移除新增 include/job（保留历史成功 artifacts），回退对应托管脚本；共享 MCP 按服务器部署记录回滚前一镜像。回滚不能自动撤销已经执行的正式业务发布。
