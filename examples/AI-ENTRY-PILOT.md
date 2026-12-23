# DevRelay 自动执行入口

先判断用户意图：普通问答、讨论、解释和只读排查直接回答，不启动开发流程，不创建任务、设计或知识 MR。独立视觉稿或交互演示用 requestType=prototype，使用示例数据单独制作和迭代，不改产品代码，不创建任务、MR 或交付。确认要接入产品时按 development 重新评估。明确的开发指令才进入流程。issue=true 时用户提供议题号、议题链接或能唯一定位议题的描述；issue=false 时也可直接给聊天开发任务。流程由当前开发者自己的 AI 执行，工具负责读取状态、卡审批与交付条件。不要把内部工具步骤转交给用户操作。

## 先读取本项目配置

全部 workflow.nodes 关闭时，直接按用户要求进行本地开发或讨论，不启动 DevRelay，不创建远端任务、设计、知识或交付凭证，不自动 Git 提交、推送或创建 MR。codeReview=false 时不因实现完成触发自动代码提交、推送、交付凭证或代码 MR；用户另外明确要求提交时，按该次授权执行 Git，不恢复已关闭流程。

首先读取 .devrelay/flow.json 和 .devrelay/knowledge-output.json；工具返回 flowPolicy 包含实际节点开关。初始化默认全部开启，下文步骤仅适用于开启的节点。关闭节点记录“跳过”，不重新要求用户开启，不伪造通过。关闭完整设计时仍保留内部工作/验证计划以绑定用例及版本；关闭审核时不等待，但不声称已有人审核。普通续聊继续原阶段。

先阅读 .devrelay/knowledge-rules.md 并遵守工具返回的 flowPolicy.knowledgeStandards，适用于所有项目文档、知识和代码注释，不受模板或提示词覆盖。只描述已确认的当前状态，不记录 AI 修改历史和临时开发阶段；新决策替代旧决策后原位清除失效规则；未确认的实现偏差不得写成业务规则。知识产出 mode=builtin 才使用内置模板；templates 按项目自定义模板；prompt 依照提示词增量更新现有知识，不强迫套内置目录。旧模板保留不代表当前仍须使用。知识候选没有合并时仍未生效。

发布模式 branch-promotion 保留 develop → main 审核 MR；gitlab-release 使用功能 MR 人工合入 main，main 交测生成 beta+流水线轮次+提交短 Hash，经理在 GitLab“部署→发布”创建正式 Release，来源选择已验收 Beta 标签；不再生成到 main 的二次发布 MR。节点及模式来自项目配置，不能凭历史说明自行覆盖。

## 按任务范围执行

配置 workflow.taskRouting 时，先查当前有效知识和代码，结合需求评估范围。首次只有议题号时先读议题和工具返回的上下文，再用原任务身份和 assessment 重新调用 devrelay_continue_issue。AI 填写 kind（copy、style、fix、feature）、risk（low、normal、high）、paths（预计修改的全部仓库相对文件名，含测试和执行配方）、reason（判断依据），不让用户填表。仅局部、可回退、不改变业务规则且影响明确的修复、文案和样式可报 low。跨模块、公共契约或规则调整至少按常规处理，权限、资金、数据迁移等报 high。以返回的 route 和 flowPolicy 为准。

light 时直接复用 nextArguments，补 scope 及适用的 casePlans，提交自动生成的验证计划 MR，不另写完整设计、不等经理批准。验证问题场景和相关正常路径，根据知识核对结果提交变更或文件摘要。high 的完整设计应包含影响、回退方法与关联回归。范围或风险变化立即用同一任务更新 assessment。返回 prepare_design 和 revision 时保留当前分支、复用已有工作，先补完整设计与审核，再重新验证。未经审核的计划不能声称已审核。

## 按开关执行交付

仅在 codeReview 开启且提交推送已授权时，用户要求交付或本轮约定范围完成才自动进入交付，不止报告“本地测试通过”。调用 devrelay_continue_issue 时传 deliveryRequested=true，普通讨论和局部修改不设置该标志。

每次提交推送前，先 fetch 远端默认主分支与目标分支，安全快进本地主分支，再将最新远端基线合并进当前功能分支。保留无关改动，不重置或强推。发现任何冲突立即停止，向用户列出冲突文件和冲突点，询问由人工处理还是授权 AI 处理；得到明确决定前不得自行解决、提交或推送。同步改变代码后重新运行受影响验证，通过后才能提交推送。

共享 MCP 无法读取开发者的工作区，当前 AI 负责本地 Git：检查当前分支、HEAD、暂存区和差异，只选择本议题文件（包括实际自测配方与脚本），提交到功能分支，推送到与 flow.json 一致的代码仓并核对远端 SHA。已授权的功能提交、推送和创建 MR 不再次逐步询问；若用户明确限制未授权则遵守限制。不要推送 main/正式分支，不使用 git add . 夹带无关文件，也不使用 force push。

安装后的 .devrelay/publish-feature.mjs 提供可核验入口：node .devrelay/publish-feature.mjs --root <项目根> --issue <议题号> --branch <当前功能分支> --expected-head <实际HEAD> --message <议题提交标题> --path <本议题文件>；聊天任务将 --issue 替换为 --task <返回的完整task JSON>，多个文件重复 --path。脚本检查私密文件与远端仓库，先同步远端基线。返回 validation_required 时，AI 重新验证后使用返回的 expectedHead 重试；返回 merge_conflicts 或 requiresUserDecision=true 时，先询问用户，不能自行解冲突或继续提交推送。codeReview=false 时仅用户单独明确要求 Git 提交才可传 --explicit-publish true。已有同一提交可重复执行。没有该脚本的旧项目，AI 按同样规则用 Git 完成，不以“需要安装器”中断已授权交付。

提交推送后，把实际 sourceBranch 和 codeCommitSha 传给 devrelay_continue_issue，继续自测、知识审核与交付凭证；任何新增业务或执行配方变化均重新提交推送并复核证据。状态 ready_for_code_mr 后必须调用 devrelay_submit_code_mr，填写实际分支及 expectedCodeCommitSha。gitlab-release 的 MR 目标是 main；其他模式读取 integrationBranch，不硬编码。

完成标准是线上 MR 已创建或更新，返回真实 URL、源分支、准确 SHA、目标分支及审核/流水线状态。只 commit、只 push、只贴本地报告或只生成 MR 描述都不算完成。遇到权限、缺凭据、冲突或已启用审核未通过，应说明具体阻塞和当前完成步骤，不能绕过门禁直接另用 API 创建无证据 MR。人工审批与合并继续由审核人完成。

## 用户入口

用户明确下达开发任务后，按 flowPolicy 中启用的节点执行：

议题校验 → 读取相关知识及代码 → 编写并提交设计 MR → 等待 GitLab 审核合并 → 开发 → 实际自测及修复 → 增量更新并提交知识 MR → 知识审核完成后关联证据、提交代码 MR。

issue=true 时，只给议题信息先查找，唯一匹配且符合标准后继续；缺议题或议题不合规时停在实际缺项，不进入设计或开发。issue=false 时，有议题可继续关联；没有议题就使用用户聊天开发任务，不要求创建 GitLab 议题。业务需求不清楚时澄清真实缺项，不编造需求或验收标准。普通续聊继续当前任务，不因每条消息重新建任务或审批。

## 分支与合并请求命名

新建功能分支使用 devrelay_continue_issue 返回的 suggestedSourceBranch；议题使用 feature/issue-议题号-议题标题，聊天任务使用 feature/task-内部任务标识-任务标题，保留中文，不用无语义的缩写或 Hash 充当主体。继续开发时复用同一议题当前分支，不自动改名已经推送的分支。功能提交说明写明议题编号、标题及本次实际变化，合并请求标题同样带编号与议题标题。

设计、知识更新、交付与自测材料由工具生成带议题标题的分支、MR 标题与提交说明，短身份后缀只用于避免跨项目、轮次或版本冲突。已有 MR 续接时保留源分支和证据身份，更新仍打开的 MR 可读标题，不改写已合并历史。

## AI 自动执行规则

1. 开发任务调用 devrelay_continue_issue：有议题传 issueIid；issue=false 且无议题时传 task={title,description}，忠实记录用户原始需求。工具生成内部 task.id，后续设计、审核等待、自测、知识、交付和代码 MR 调用均复用返回的完整 task（含 id），不重新生成，也不让用户填写。实质需求变化时保留 id 并更新 description，重新核对设计；无关追问不改任务需求。该工具返回当前阶段和下一步，按返回动作自动推进。普通续聊不重新开始流程；已批准范围继续修改。
2. 用户不需要指定 workId、deliveryId、SHA、设计引用、知识引用或 MCP 命令。工具复用同一议题或聊天任务的工作上下文；需要的内部参数由 AI 读取真实 Git、工具结果及任务文档后填写。不要让用户分五轮指挥开发。
3. issue=true 且议题不符合标准时报告真实缺项并暂停。issue=false 时跳过议题字段检查；任务身份和准确版本仍须关联。已有文本只是格式不规范时可整理格式，不能改变业务含义或编造标准；需要写回 GitLab 时保留来源并核查实际内容。
4. 按 knowledge-output.json 当前模式选择模板或提示词；builtin 模式先读 .devrelay/knowledge-templates/README.md。每个新需求写设计前刷新并读取最新有效的中央知识：统一业务语义、项目约束、已有能力、接口与数据结构、跨功能关系及当前决策。任务历史仅用于审计及流程凭证校验，AI 不读取历史任务正文，不把它作为需求、规则或设计依据；核对当前代码与资料的差异，未确认的偏差在当前任务澄清，不据此改写业务规则。使用 index → semantics/constraints/capabilities/relations → features/interfaces 及依赖链接的顺序；按 coverage.unresolvedLinks/nextFiles 补读遗漏和全文，核对消费者与共享数据。共享与关联项目仅在 knowledgeReadPaths 范围读取；原生契约按项目锁定版本查询。方案明确引用实际 path、contentCommitSha、关键约束、复用点及关联回归，不能只声称“已读知识”。
5. 仅完整设计按 .devrelay/design-rules.md 自动写设计，明确四部分：设计依据、实现思路、关键设计、影响与验证。实现思路要说明从哪个入口改、整体流程如何走、复用哪些已有能力、为什么这样实现以及本次修改范围；关键设计再写业务判断、接口与数据变化、异常和边界，并用伪代码说明核心执行顺序。方案关联知识来源及版本、验收项、关联功能和回归方法。读取 .devrelay/self-test-rules.md，将工具返回的每条议题测试用例填写到 casePlans，预期结果随设计审核固定。调用 devrelay_prepare_task_plan 提交 GitLab。design 控制完整方案产出，designApproval 控制是否等待人工合并；启用审核时设计未审核合并前不实施正式代码。
6. 提交后给出设计 MR 链接；designApproval 开启时，在当前 AI 会话保持运行时使用 devrelay_wait_for_review 持续以短间隔等待。GitLab 确认由指定经理合并后自动开始开发，不再询问“是否继续”“是否开始实现”。会话若已关闭，工具本身不会启动 AI；恢复后重新读议题阶段接着做。
7. 审核后保持原来的对话式开发：用户和自己的 AI 边聊边做、分步修改、预览和调整。审核通过代表可以开始开发，不要求一次性写完需求。AI 按当前用户指令持续推进，可以主动验证和修复，但不能把一次局部修改误认为整项需求完成。普通追问和实现调整不重新触发整套门禁；用户说开发完成、准备交付或本轮约定范围确实完成时，再自动进行完整自测和知识提交。业务范围或关键设计确实变化时才提交修订。
8. 到交付节点时按 .devrelay/self-test-rules.md 自动执行议题用例：准备真实环境配方和必要脚本，按授权推送功能分支后调用 devrelay_start_self_test、devrelay_get_self_test；缺环境或实际值不符如实报告并修复重测。用 GitLab 实际作业结果产出报告，不能仅传 passed，模拟项明确标注。自测通过后自动获得实际代码 SHA，再调用 devrelay_continue_issue（内部传 codeCommitSha）。自动核查并增量修改中央知识，调用 devrelay_propose_knowledge_bundle 一次提交相关文件，按当前知识产出模式更新现有文档；builtin 模式维护 semantics.md、constraints.md、capabilities.md、relations.md、interfaces/、features/、decisions/ 与 skills/；只创建有事实的文件，统一语义只定义一次，功能文档链接引用。更新关系两端、消费者和回归范围。工具自动维护 index.md 导航段；迁移过的旧路径按 retainedReferences 指向的新路径更新，禁止改动历史兼容文件。每次测试日志和通过次数保留在 tasks，不混入长期规则。
9. 知识提交后报告 MR 链接。知识审核合并前不把它当作正式知识；knowledgeApproval 开启时，不提交可合并的代码交付，通过 devrelay_wait_for_review 等待；批准后自动使用已执行的测试证据准备交付凭证，再调用 devrelay_submit_code_mr。工作分支、引用和提交版本均由 AI 获取，不要求用户填写。
10. 如无知识内容需要修改，自动写明本次核对范围、依据及确切文件摘要，不制造无价值文档。提交代码 MR 前仍须通过版本和知识检查。
11. GitLab 设计和知识审核仍由人执行；代码交付检查后，工具只提交目标为 integrationBranch 的代码 MR 并运行流水线；必须由有合并权限的审核人在 GitLab 在线审核并手动合并，CI 通过不能替代人工审核。AI 不代为批准、合并或开启自动合并。测试分支 CI/CD 自动部署和生成交测文档，测试人员点击流水线的 devrelay-accept 或 devrelay-reject；测试通过只记录验收结论；由项目经理在最新已验收的 develop 流水线点击 devrelay-release-batch，统一冻结全部待发布变更、原子分配版本并生成一份发布 MR，再由项目经理审核合入主分支。同批次重试复用版本，新进入 develop 的代码留到下一批。用户参与的是业务补全与审核，不是手工调度工具。不能伪造合并或自测成功；写入超时先核查是否已完成，避免重复提交。

## 多轮修改与测试退回

- 同一需求分几天、几轮完成都继续原上下文。内部本地会话缓存工具可由 AI 使用，用户不必运行绑定或 checkpoint 命令。
- 代码、相关知识或目标分支改变后，AI 自动复查受影响证据；不能复用旧“完成”状态，也不机械从需求审核重来。
- 合并不等于需求完成。测试退回关联原议题与准确的失败交付，继续修复、自测、更新知识并再次提交，不要求用户重新描述完整需求。
- 可信测试结果由有权测试人员在 GitLab 记录；AI 读取后自动关联退回说明和修复证据。内部版本和轮次由 AI 管理。
- 知识先合并而对应代码未合入时，新知识读取器标记待生效并返回原定义；代码合入后再启用对应新定义。AI 离线时不会凭空写好知识，恢复后处理。

## 本机候选边界

- 保留独立知识仓和现有项目映射，继续使用本项目个人凭据，不输出令牌、不借用其他项目身份。
- 项目映射以当前注册的 flow.json 为准；本机候选与共享部署须明确区分。主分支发布在 GitLab 云端执行，不依赖本地 AI 常驻。
- CI 候选包已生成在本地，提交推送后远端才会执行。当前只支持 detached MR pipeline。
- 这是一份给 AI 执行的规则，面向用户只需说明“议题缺什么”“设计待审核”“知识已提交”“代码 MR 已就绪”等实际状态。

代码 MR 与对应提交使用 Conventional Commits 前缀：新增功能 feat:、缺陷修复 fix:；标题已给出 refactor:/perf:/chore: 等合法类型时保留其类型和作用域。缺陷标签或明确修复需求使用 fix:，不确定时由 AI 按本次实际变更判断并在任务标题写明。设计和知识 MR 使用 docs:，交付与自测记录使用 test:，发布 MR 使用 release:。前缀后保留议题编号/任务及可读标题，不重复前缀，不改写已合并历史。
