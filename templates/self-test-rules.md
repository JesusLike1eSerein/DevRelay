# 议题用例与开发自测

用户只提供议题。当前开发者自己的 AI 自动准备设计、运行环境和测试代码，调用工具跟踪真实结果；不要求用户填写内部编号、流水线 ID 或 SHA。普通对话和分步修改不触发交付门禁。

## 设计时

1. 读取议题“测试用例/测试场景”段，支持自然语言“用例：…”和 Markdown 子标题；稳定编号由工具提取或生成。用户写前置条件、操作与预期即可。缺少业务预期时补齐，不从实现反推预期。
2. 对 devrelay_continue_issue 返回的每条 testCases，填写 casePlans：caseId、implementation、verification。实现思路说明如何满足用例；验证方式和可执行预期与设计一起审核。
3. HTTP 用例使用 driver=http，request={path,method,body}，expected={status,body}；command 用例用脚本操作真实应用（可包括 Playwright），标准输出 JSON，expected={exitCode:0,output:预期JSON}。expectedDescription 写自然语言判断依据。
4. 轻量验证计划仅使用真实 HTTP 或命令用例。需要模拟时先提交完整设计并接受审核。外部依赖模拟只能使用设计已明确批准的 driver=mock，在报告中标注模拟，不能替代需要真实接口/页面验证的用例。全部相关用例必须有设计对应；用例或预期改变后按新版本核对/修订设计。

## 开发完成、准备交付时

1. AI 按批准计划实际自测，修复问题。准备并提交项目适配文件 .devrelay/self-test-execution.json 及必要测试脚本；不要提交临时结果和凭据。运行时、端口和依赖安装按项目选择。
2. 配方只描述运行环境及 command/mock 用例的执行入口，不能覆盖已审核的预期结果。示意结构如下（按实际项目生成，不原样提交占位值）：

```json
{
  "schemaVersion": 1,
  "baseUrl": "http://127.0.0.1:3000",
  "prepare": [],
  "service": {"command": "node", "args": ["src/server.mjs"], "healthPath": "/health"},
  "cases": {
    "TC-具体编号": {"command": "node", "args": ["tests/具体测试入口.mjs"]}
  }
}
```

HTTP 用例由执行器按批准请求直接发起并比较响应，不需要在 cases 重写请求。外部预览环境不启动 service 时，必须提供 versionPath，其真实响应包含与本轮代码一致的 commitSha。页面/设备操作由项目测试脚本实现；没有必要运行条件时记录受阻，不能声称通用执行器已操作了页面或设备。

业务测试需要数据库或私有依赖凭据时，在配方 envKeys 中仅列所需 CI 变量名（例如 DB_PASSWORD、NPM_TOKEN），值仍留在项目 CI 私密变量中。GitLab/DevRelay 工作流令牌不传入用例进程；执行结果不得包含私密值。

3. AI 获取实际功能分支、按授权推送，调用 devrelay_start_self_test。该工具启动 API 类型功能分支流水线，无需先有代码 MR，避免与交付凭证互相依赖。禁止在 develop/main 运行该专用流程。
4. 使用 devrelay_get_self_test 读取结果；缺少配方、环境不通、脚本失败或实际值不符合预期时显示 blocked/failed。修复后推送最新代码并新建自测轮次，不覆盖失败历史。普通回归测试仍按现有 CI 执行。
5. 用例执行器自动生成 devrelay-self-test/results.json 和 self-test.md，记录原始用例、代码/设计/环境、真实请求或命令、实际结果、预期、时间和证据。command 脚本需要代码审核，结构化输出本身不证明脚本操作充分。
6. 用例通过后自动增量更新知识、准备交付；向 devrelay_prepare_delivery 内部传 selfTestEvidence 的 pipelineId/jobId。工具从 GitLab 获取成功作业、精确 SHA 和真实结果产物，重新比较已批准预期，拒绝仅传 passed 或旧版本/模拟冒充结果。

## 报告与历史

交付凭证 MR 同时保存 tasks/v2/<工作标识>/self-test.md，以及 self-tests/<流水线>-<作业>/results.json、自测报告。记录内包含逐例证据，长期保留；代码 MR 自动附报告链接。人工审核/验收保留，不把 AI 自测当成人工 QA。

新项目默认 requireIssueCases=true。旧项目历史设计/凭证继续按原格式读取；升级该配置后，当前交付必须使用新用例计划，历史发布追溯不被重写。没有用例的旧流程报告明确标注为开发者记录，不能冒充已核验的逐例测试。
