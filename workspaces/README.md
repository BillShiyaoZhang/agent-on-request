# 独立研究者 workspace

`alice/` 与 `bob/` 各自包含身份与版本清单、本体、知识图谱、初始规则模板、技能清单和独立维护的技能正文。每个 manifest 的 `publishedSkillIds` 指定该角色可向对端介绍的技能。空数组表示不公布技能；旧版种子沿用其技能清单。

这些目录是只读、版本化的种子。每位观众使用新的运行空间；同一观众的三个任务可以积累信息并延续规则。运行产物、接收内容、Hermes 状态和真实授权账本写入各自的运行目录，不修改种子。

修改初始资料后，先审阅变更，再运行：

```sh
node workspaces/update-manifests.mjs alice
node workspaces/update-manifests.mjs bob
```

加载器检查 `manifest.json` 及每个列入清单的文件指纹。文件跨出本方目录、缺失或未经清单更新时，初始化会明确失败。校验值用于复现起始条件；种子的发布和修改仍由演示维护者负责。

`demo/environment/` 保存双方可独立取得的公共会议与模拟场地信息。各角色的可选演示数据位于 `demo/environment/workspaces/alice.json` 和 `demo/environment/workspaces/bob.json`，包括日程、资料、兴趣和个人报告标注。文件存在时按各自 workspace manifest 的指纹校验，缺少文件或某项数据时使用空数组。加载的文件也保存在本轮种子快照中。`demo/acceptance/` 的参考对应仅供测试。
