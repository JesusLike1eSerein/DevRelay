# 接入已有 CI/CD：只增加流程节点

DevRelay 管理议题、知识查询、方案审核、真实自测、知识更新、交测验收和发布追溯。项目的 CI/CD 负责测试、构建、部署及环境健康检查。单服务、多服务都按项目实际流水线接入，不要求统一部署方式。

## 核心流程

议题校验 → 读取已有知识并核对代码 → 设计方案与验证计划人工审核 → 分步开发 → 按议题测试用例真实执行自测 → 提交自测报告及证据 → 增量更新知识并人工审核 → 代码 MR 人工审核合入 develop → 项目原生 CI/CD → 生成交测文档 → 人工验收 → 经理统一发起发布批次 → 冻结代码并动态分配批次版本 → 经理审核合入 main → 项目原生发布 CI/CD → 发布说明及上一版本差异。

续聊恢复同一议题，不因每次修改重走全流程。方案范围变化才需要更新相应方案与审核。测试退回继续原议题，改完后重新执行受影响测试、更新报告与知识，生成新的交测轮次。旧结论保留。

CI 作业成功不能代替逐例真实自测；自测继续使用 test-plan.json、case-runner 和执行证据。没有执行或执行受阻的用例必须如实记录，不能补写“通过”。

## 配置

在安装配置的 settings 中使用：

```json
{
  "ciAdapter": {
    "mode": "existing-ci",
    "runtimeImage": "node:22.19.0-alpine",
    "environment": {"mode": "shared", "name": "开发测试共用环境"},
    "checkpoints": {
      "handoff": {"afterJobs": ["项目现有关键测试作业", "项目现有交测部署作业"]},
      "publish": {"afterJobs": ["项目现有发布作业"]}
    }
  },
  "releaseVersion": {"prefix": "devrelay-batch-v", "initial": "0.1.0", "bump": "patch"}
}
```

- afterJobs 填已有 CI 中真实的作业名，可来自本地、共享或远程 include。由项目选择交测/发布前必须完成的作业。没有成功执行、SHA 不匹配或允许失败的作业不能作为这些关键步骤的完成依据。
- publish.afterJobs 可以留空，发布记录默认放在 .post，等待原有普通阶段结束。若原生发布作业也是 .post，需显式填写它，避免并行运行。
- 运行镜像只需 Node >=22.12；不需要 Docker、SSH 或部署服务器权限。逐例自测需要额外运行时或浏览器时，用 ciAdapter.selfTestImage 指定项目实际镜像。
- environment.name 只是交测显示名称；url 可选。测试和发布验证共用环境不要求第二台服务器。
- 不需要根目录 Dockerfile，不要求作业必须叫 test，也不强行要求已有项目新增 JUnit。已有报告和原生作业产物仍归 CI 管理。
- DevRelay 批次版本使用 devrelay-batch-v 前缀，与原有服务级版本、镜像标签分开。
- 不填写部署主机、目录、容器、SSH 私钥。部署方式、是否重新部署、健康检查、回滚和多服务组合继续由项目原 CI 决定。DevRelay 不额外声称服务已经健康。

若原生 CI 已输出不可变镜像清单，可在 handoff/publish 中增加可选 manifest：

```json
{"afterJobs":["native-manifest"],"manifest":{"job":"native-manifest","path":"image-manifest.json"}}
```

该产物格式为 `{ "schemaVersion": 1, "commitSha": "本轮完整 SHA", "images": [{"reference":"实际镜像引用","digest":"sha256:实际摘要"}] }`。只有真实匹配的产物才进入追溯清单；不能把部分镜像的原生清单伪装成整个生态已经部署。

## 安装会改哪些 CI 内容

保留原 stages、脚本、镜像、依赖、构建产物、服务版本、部署条件及人工操作。通过 include 增加 DevRelay 的 .pre/.post 节点；仅给原生作业增加独立逐例自测流水线的隔离规则，避免专用自测 API 请求触发全项目部署。workflow 增加 MR 门禁、专用自测及 DevRelay 内部标签规则，不强制原生部署从 main 改到 develop。

现有 only/except 作业保留原有分支条件，只增加独立自测的 except:variables 隔离；不强迫项目迁移为 rules。远程 include 的原生作业需要在共享 CI 模板中同样隔离 `DEVRELAY_SELF_TEST_ONLY == "1"`；安装器不会下载并改写外部模板。

已有项目先运行 install --preview；应用后通过接入 MR 审核流程文件。新建项目可使用已有 CI 模板后选择 existing-ci；确实没有 CI 的单容器项目可继续选 runner-docker。开发者自己的 AI、项目契约和既有知识权威继续生效。
