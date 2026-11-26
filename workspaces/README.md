# 独立研究者 workspace

`alice/` 与 `bob/` 各自包含身份与版本清单、本体、知识图谱、初始规则模板、技能清单和独立维护的技能正文。每个 manifest 的 `publishedSkillIds` 指定该角色可向对端介绍的技能。空数组表示不公布技能；旧版种子沿用其技能清单。

这些目录是只读、版本化的种子。每位观众使用新的运行空间；同一观众的三个任务可以积累信息并延续规则。运行产物、接收内容、Hermes 状态和真实授权账本写入各自的运行目录，不修改种子。

换机时使用同一 Git 版本。Docker 从该版本的种子安装各角色技能，Hermes 模型初始值和工具范围也由源码配置。要让工作台里的临时调整成为下一台电脑的默认配置，把改动写回对应的种子或 Docker 配置。本机密钥、PIN、历史会话和已作出的授权决定保存在本地。

修改初始资料后，在项目根目录用 nvm 选择 Node 26，再更新两个角色的清单并运行种子校验。

```sh
node workspaces/update-manifests.mjs alice bob
node --test test/research-workspace-seeds.test.mjs
```

加载器检查 `manifest.json` 及每个列入清单的文件指纹。文件跨出本方目录、缺失或未经清单更新时，初始化会明确失败。校验值用于复现起始条件；种子的发布和修改仍由演示维护者负责。

每个角色独立维护 `skills/<id>/SKILL.md`。技能可在 `skills.json` 里声明配套动作，给出动作 ID、用途、同目录 JavaScript 文件名和适用上下文。把代码和正文一起审阅并更新 manifest。`skill_action` 按已认证的角色和任务查找动作，只将该上下文的结构化数据交给代码。配套函数用 `function run(input)` 接收并返回 JSON。授权、投递和回执通过平台工具处理。

`demo/environment/` 保存双方可独立取得的公共会议与模拟场地信息。各角色的可选演示数据位于 `demo/environment/workspaces/alice.json` 和 `demo/environment/workspaces/bob.json`，包括日程、资料、兴趣和个人报告标注。文件存在时按各自 workspace manifest 的指纹校验，缺少文件或某项数据时使用空数组。加载的文件也保存在本轮种子快照中。`demo/acceptance/` 的参考对应仅供测试。
