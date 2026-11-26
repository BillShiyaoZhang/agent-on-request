# 公共演示环境

`conference.json` 是虚构会议的公开节目与场地资料。它不包含 Alice 或 Bob 的研究兴趣、个人主题标注或跨本体映射。双方可以分别检索同一份公开资料，并以各自的知识解释它。

每位观众的模拟预约状态由对应运行空间独立保存；这里的场地列表是初始环境种子。

`workspaces/alice.json` 和 `workspaces/bob.json` 是角色隔离的可选场景数据包，分别由各自 workspace 的 `manifest.json` 审阅和校验。包内的 `calendar`、`materials`、`interests` 和 `reportAnnotations` 都是可选数组，初始化时只读取本方数据包。省略数据包可用本体、知识图谱、技能和规则初始化角色。
