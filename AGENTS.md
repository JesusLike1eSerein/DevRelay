# DevRelay MCP

本仓维护 GitLab AI 开发流程 MCP。项目接入和服务开发分别处理。

- 用户要求给新项目安装/注入 .devrelay、接入 DevRelay 时，先读 [.agents/skills/devrelay-install/SKILL.md](.agents/skills/devrelay-install/SKILL.md)，使用已有 scripts/install-project.mjs，兼容目标项目现有知识仓与工作流。
- 项目安装源以 https://github.com/JesusLike1eSerein/DevRelay.git 的远端默认分支为准，每次安装先获取并记录提交 SHA；本机源码位置不作为安装事实源。明确指定的候选版本或离线版本须单独标明。
- 服务架构以 [共享服务与本地配置](共享服务与本地配置.md) 为准。每次请求使用目标项目本地映射和个人 GitLab Token，不能增加固定服务器项目配置或全局 GitLab 凭据回退。
- 所有文档和代码注释仅描述已确认的当前状态，不记录 AI 修改历史或临时开发阶段；新决策生效后清除失效规则，不将未确认的实现偏差写成业务规则。任务历史仅供审计及流程校验，不进入 AI 知识读取或后续需求的业务判断；新需求先读取最新有效知识并核对代码。模板与提示词不能覆盖这些标准。
- 源码在 src/，安装/桥接/CI 工具在 scripts/，示例在 examples/，服务回归在 tests/。修改后运行 npm run check 和 npm test。
- 安装 Skill 源文件随代码维护；通过 scripts/install-skill.mjs 安装到个人技能目录后，新会话可直接发现。安装 Skill 不是给任意项目创建议题、修改 CI、提交或合并的额外授权。
