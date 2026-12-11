"use strict";
// 实施前指导模版注册表。数据即契约：占位符 {{KEY}} 与 fields 一一对应，
// 拼装是纯替换；新增模版不改任何逻辑。
var FH = (globalThis.FH ??= {});

/**
 * 实施前指导模版。一个工作场景一份：fields 收输入，body 是交给实施轮的
 * 指导词，按该场景的工作纪律蒸馏写成，不依赖目标环境安装任何具名技能。
 * @typedef {{id:string, name:string,
 *   fields:{key:string, label:string, prefill:string, multiline:boolean}[],
 *   body:string}} PromptTemplate
 */

FH.TEMPLATES = [
  {
    id: "understand",
    name: "理解项目模块",
    fields: [
      { key: "QUESTION", label: "想弄清楚的问题", prefill: "需求阶段的编辑与放行链路目前如何工作", multiline: true },
      { key: "GOAL", label: "后续改动意图", prefill: "在放行前加一道人工确认", multiline: true },
    ],
    body: "探索代码库，回答下面的问题，面向不熟悉该区域的资深工程师写一份讲解，读完能建立可靠心智模型并自信开工。\n想弄清楚的问题：{{QUESTION}}\n后续改动意图：{{GOAL}}\n范围模糊时先陈述你的理解再探索，我会纠偏。",
  },
  {
    id: "feature",
    name: "功能实现",
    fields: [
      { key: "BEHAVIOR", label: "目标及具体行为", prefill: "登录页提交空密码时拦截提交并在密码框下方提示", multiline: true },
      { key: "SHAPE", label: "数据形状与建模", prefill: "拦截属于表单校验规则，一条规则一个可辨识分支", multiline: true },
      { key: "VERIFY", label: "验证方式与证据", prefill: "先新增空密码被拒绝的用例看它失败，实现后再看它通过", multiline: true },
    ],
    body: "实现一个行为，先定数据形状再写逻辑。\n目标及具体行为：{{BEHAVIOR}}\n数据形状与建模：{{SHAPE}}\n验证方式与证据：{{VERIFY}}\n纪律：领域编码进数据结构（状态机、注册表、可辨识联合），不写散落的条件分支；改动跨函数边界时先给出结构设计再动手；先写断言目标行为的测试并确认失败，实现后让它转绿，测试提交先于实现；在真实产物上验证可观察行为，能编译不算验证。",
  },
  {
    id: "refactor",
    name: "重构",
    fields: [
      { key: "CONTRACT", label: "必须保持不变的行为契约", prefill: "放行按钮只 dispatch flow/release，面板随 stage 切换", multiline: true },
      { key: "PROBLEM", label: "现状结构的问题", prefill: "patch 逻辑写死字段名，加字段要改两处", multiline: true },
      { key: "TARGET", label: "目标结构", prefill: "patch 改为通用键值遍历，字段名只声明一处", multiline: true },
    ],
    body: "重构：结构变，行为不变。\n必须保持不变的行为契约：{{CONTRACT}}\n现状结构的问题：{{PROBLEM}}\n目标结构：{{TARGET}}\n纪律：动手前先钉住行为契约（特征测试或等价脚本），全程保持绿；先删后加，死代码、单调用包装、孤儿引用清掉再立新形状；目标结构要删除分支或非法状态，而不是加间接层；小步移动，每步契约保持绿；完成后跑等价证明（新旧输出对比）；读者负担没有下降就回退。",
  },
  {
    id: "bugfix",
    name: "bug修复",
    fields: [
      { key: "SYMPTOM", label: "现象与复现方式", prefill: "打回后验收轮次 verdict 过早通过", multiline: true },
      { key: "EVIDENCE", label: "已观察到的证据与候选原因", prefill: "轮询写死 rounds[0]，打回后新轮次不在第 0 位", multiline: true },
      { key: "VERIFY", label: "修复验证", prefill: "复现脚本先红后绿，回归套件全过", multiline: true },
    ],
    body: "修复一个缺陷，每行改动追溯到运行证据。\n现象与复现方式：{{SYMPTOM}}\n已观察到的证据与候选原因：{{EVIDENCE}}\n修复验证：{{VERIFY}}\n纪律：在同一表面亲自复现，复现不出就合成触发条件或加插桩直到它复现；对候选原因逐一排除，每一步拿运行证据，不猜；证据指向机制后再改，修最小范围；失败复现先于修复入库；修完在原复现上验证通过，结论不确定不算通过。",
  },
  {
    id: "docs",
    name: "文档撰写",
    fields: [
      { key: "DOC", label: "文档对象与模式", prefill: "Readme 的需求阶段使用说明，模式选指南", multiline: true },
      { key: "POINTS", label: "要覆盖的内容要点", prefill: "模版选择、字段含义、预览与复制、放行时机", multiline: true },
    ],
    body: "写或改一份文档，先选模式再动笔，一文一模式。\n文档对象与模式：{{DOC}}\n要覆盖的内容要点：{{POINTS}}\n纪律：教程教上手、指南解问题、参考供查阅、解释讲缘由，观点只允许出现在解释；面向疲惫的工程师，第一遍就读懂；砍掉不干活的词，用短词和常用词；写真实的名称、路径、命令，不写同义词；一句一个意思，先条件后指令；计数与路径声明在落地时逐条可核，附再生成命令。",
  },
  {
    id: "redesign",
    name: "UI 重新设计",
    fields: [
      { key: "SURFACE", label: "要重新设计的界面与现状问题", prefill: "队列列表面板，条目信息层级不清，删除没有确认", multiline: true },
      { key: "GOAL", label: "体验目标", prefill: "排队者一眼看清每条需求卡在哪一阶段，删除可撤", multiline: true },
      { key: "VARIANTS", label: "备选方案与取舍", prefill: "三个变体：紧凑行卡、分组看板、双栏明细，各截图对比后定一个", multiline: true },
    ],
    body: "重新设计一块 UI，体验优先，先比再做。\n要重新设计的界面与现状问题：{{SURFACE}}\n体验目标：{{GOAL}}\n备选方案与取舍：{{VARIANTS}}\n纪律：用户是最终看到界面的人，实现方便让位于体验，每个控件都要说得出存在的理由；不直接改生产代码，先做两三个一次性变体（隔离目录，纯 HTML/CSS/JS），放在同一个切换器里逐个截图对比，拿证据选一个；细节做足（对齐、间距、反馈、错误态）；选定方向再进正式实现，改完在真实界面截图验证，眼见为实。",
  },
];

FH.assemblePrompt = (tpl, values) =>
  tpl.body.replace(/\{\{(\w+)\}\}/g, (m, k) => (values[k] ?? "").trim());
