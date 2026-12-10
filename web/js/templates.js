"use strict";
// 实施前指导模版注册表。数据即契约：占位符 {{KEY}} 与 fields 一一对应，
// 拼装是纯替换；新增模版不改任何逻辑。
var FH = (globalThis.FH ??= {});

/**
 * 实施前指导模版。
 * @typedef {{id:string, name:string, skill:string,
 *   fields:{key:string, label:string, prefill:string, multiline:boolean}[],
 *   body:string}} PromptTemplate
 */

FH.TEMPLATES = [
  {
    id: "tdd",
    name: "TDD 测试先行",
    skill: "tdd",
    fields: [
      { key: "USER_TARGET", label: "目标及具体行为", prefill: "登录页提交空密码时拦截提交并在密码框下方提示", multiline: true },
      { key: "AI_VERIFY", label: "验证方式", prefill: "先新增空密码被拒绝的用例看它失败，实现后再看它通过", multiline: true },
    ],
    body: "使用 tdd 技能帮我：通过测试来构建目标及具体行为：{{USER_TARGET}}验证方式：{{AI_VERIFY}}检查结果：观察测试因缺少该行为而失败，然后在实现后使其通过；运行相关的回归测试套件",
  },
  {
    id: "architect",
    name: "先设计后编码",
    skill: "architect",
    fields: [
      { key: "TASK", label: "要做的事", prefill: "给需求阶段增加实施前指导模版", multiline: true },
      { key: "CONTEXT", label: "涉及的系统与模块", prefill: "需求阶段面板与模版注册表", multiline: true },
    ],
    body: "使用 architect 技能帮我：先不写代码。本次改动涉及：{{CONTEXT}}目标：{{TASK}}请先梳理改动触及的每个系统，然后给出两种不同的结构设计（类型、签名、模块边界），选出每份状态只有一个归属、每件事只有一种做法、调用方需要知道得最少的那一种；权宜之计重复出现时按重新设计处理，不要继续打补丁。",
  },
  {
    id: "how",
    name: "改动前摸底",
    skill: "how",
    fields: [
      { key: "QUESTION", label: "想弄清楚的问题", prefill: "需求阶段的编辑与放行链路目前如何工作", multiline: true },
      { key: "GOAL", label: "后续改动意图", prefill: "在放行前加一道人工确认", multiline: true },
    ],
    body: "使用 how 技能帮我：改动前先摸底。我想弄清楚：{{QUESTION}}后续打算：{{GOAL}}请探索代码库，面向不熟悉该区域的资深工程师写一份讲解，读完能建立可靠心智模型并自信开工；范围模糊时先陈述你的理解再探索，我会纠偏。",
  },
  {
    id: "interrogate",
    name: "方案对抗审查",
    skill: "interrogate",
    fields: [
      { key: "SCOPE", label: "待审查的方案或改动", prefill: "打回后新轮次续接同一会话的设计", multiline: true },
      { key: "INTENT", label: "意图与验收口径", prefill: "历史轮次完整保留且新轮次带着打回原因继续", multiline: true },
    ],
    body: "使用 interrogate 技能帮我：对我的方案做对抗审查。方案：{{SCOPE}}意图：{{INTENT}}评审者以破坏它为目标：每条发现必须由一次真实运行证明（失败测试、复现脚本或命令输出），写明标题、确切命令、实际输出与意图要求的输出，没跑过的一律不报；只报告发现，不要顺手修复；没有发现也是有效结论。",
  },
  {
    id: "blast-radius",
    name: "影响面预检",
    skill: "blast-radius",
    fields: [
      { key: "CHANGE", label: "改动内容", prefill: "验收检查改为在实施分支上自动运行", multiline: true },
      { key: "SAFE_FACT", label: "安全所依赖的关键事实", prefill: "检查只读工作区，不产生任何提交", multiline: true },
    ],
    body: "使用 blast-radius 技能帮我：评估这次改动的影响面。改动：{{CHANGE}}我判断它安全所依赖的关键事实：{{SAFE_FACT}}不要只列调用方清单，找出 grep 看不到的破坏路径（所依赖库的源码与锁定版本、微任务与卸载时序、接口返回的 JSON、读取同一字节的下游模块、特性开关）；每条风险给出真实概率、真实代价与核实方式；最后写一个小脚本调用真实代码证明那个关键事实并附运行输出。",
  },
  {
    id: "model-domain",
    name: "状态建模指导",
    skill: "principle-model-the-domain",
    fields: [
      { key: "FEATURE", label: "要实现的功能", prefill: "定时任务到点创建需求并去重", multiline: true },
      { key: "STATE", label: "需要建模的状态", prefill: "任务启用状态、上次运行时间、是否已有未放行的同模板需求", multiline: true },
    ],
    body: "使用 model-the-domain 原则帮我：实现 {{FEATURE}}时把领域编码进数据结构，而不是散落的条件分支。需要建模的状态：{{STATE}}优先：状态机替代散落布尔、带类型的模型替代松散参数、注册表或可辨识联合替代跨文件分支、reducer 替代临时突变；形状已清晰且不会生长的平凡代码保持平凡。完成后自查：是否又长出一个 if/else 分支，是否出现需要人工保持同步的第二个布尔。",
  },
  {
    id: "test-behavior",
    name: "测试行为断言",
    skill: "principle-test-behavior-not-implementation",
    fields: [
      { key: "BEHAVIOR", label: "要验证的行为", prefill: "队列自动取最早一条进入需求阶段", multiline: true },
      { key: "INTERFACE", label: "公开入口", prefill: "HTTP API 与 SSE 事件流", multiline: true },
    ],
    body: "使用 test-behavior-not-implementation 原则帮我：为 {{BEHAVIOR}}写测试。只断言使用者能观察到的行为（返回值、错误、可读回的状态、对外部系统的影响），从 {{INTERFACE}}驱动并给具体输入，期望值由需求推导而非由被测代码计算。自查两问：故意做错行为时测试必须失败；只改内部实现而可观察结果不变时测试必须仍然通过。断言调用方据以分支的错误类型，不要断言错误文案。",
  },
  {
    id: "attack-premise",
    name: "屡败先验前提",
    skill: "principle-attack-the-premise",
    fields: [
      { key: "FAILED_FIXES", label: "已失败的修复尝试", prefill: "两次调整重试间隔后失败依旧", multiline: true },
      { key: "PREMISE", label: "每次失败都默认的前提", prefill: "失败由超时设置过长导致", multiline: true },
    ],
    body: "使用 attack-the-premise 原则帮我：同一处已失败多于一次修复。失败尝试：{{FAILED_FIXES}}这些修复共同默认的前提：{{PREMISE}}先把这个前提写下来再直接检验：找一个若前提为假就会得到不同结果的观察并执行它，同时关注失败在哪里分布而不是多大；证据若推翻前提，转向失败共同暴露的结构问题，不要再写默认同一前提的下一个修复。",
  },
];

FH.assemblePrompt = (tpl, values) =>
  tpl.body.replace(/\{\{(\w+)\}\}/g, (m, k) => (values[k] ?? "").trim());
