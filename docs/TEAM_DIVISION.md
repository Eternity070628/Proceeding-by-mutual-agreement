# 四人研发分工与并行协作手册

> 本文档将整个应用拆分为四条职责清晰、目录物理隔离的研发泳道。每位成员在自己的泳道内拥有端到端决策权，通过先冻结共享类型与组件 Props 契约，实现四人并行开发、低耦合集成与零合并冲突。

---

## 一、四条研发泳道总览

| 泳道编号 | 成员（填写姓名） | 角色定位 | 分支前缀 | 端到端负责范围 |
| :---: | :---: | :--- | :--- | :--- |
| **泳道 A** | `姜胜杰` | **UI 系统与移动端交互架构** | `feat/ui-*` | 视觉设计系统、基础组件库、路由与全局导航壳、全量页面展示层与多端适配 |
| **泳道 B** | `陈思睿` | **AI 编排与引导式需求采集** | `feat/ai-*` | 多智能体规划编排、外部模型/检索双模适配、引导式多轮问答状态机、攻略链接解析 |
| **泳道 C** | `祁永琛` | **行程引擎、预算与版本内核** | `feat/version-*` | 类 Git 版本内核、单源预算派生、混合路线图与外部导航、实时气象与应急重排、系统日历协同 |
| **泳道 D** | `梅傲` | **平台底座、实时协同与执行闭环** | `feat/collab-*` | Monorepo 与数据库底座、注册登录与好友体系、WebSocket 实时房间、冲突分级与互斥投票、待办同步与隐私控制 |

---

## 二、目录所有权与详细交付清单

### 泳道 A · UI 系统与移动端交互架构
- **独占路径**：
  - `apps/mobile/src/design-system/`（Token 定义、基础原子与复合 UI 组件）
  - `apps/mobile/app/`（Expo Router 路由布局与页面容器壳）
- **核心职责**：
  1. 维护「清爽现代旅志风（Modern Travel Editorial）」设计系统，统一颜色、字号阶梯、圆角、阴影、动效曲线与触控热区标准；
  2. 提供高内聚业务展示组件：`FloatingTabBar`、`FloatingAiOrb`、`ProvenanceBadge`、`ConfirmSheet`、`BudgetGaugeCard`、`RouteTopologyMap`、`GitCommitGraph`、`GrillQuestionCard`、`ConflictVoteCard`；
  3. 组装全部页面的视觉布局与空态、加载态、错态，并向泳道 B / C / D 暴露稳定的 Props 接口；
  4. 负责 iOS、Android 及 Web 移动视口的响应式走查与交互细节打磨。

### 泳道 B · AI 编排与引导式需求采集
- **独占路径**：
  - `packages/domain/src/intake/`（约束集构建、引导式问答状态机、自定义文本语义归类）
  - `packages/domain/src/validation/`（时间/预算/地点/个人日程硬约束校验器）
  - `apps/server/src/orchestrator/`（模型抽象层、搜索与链接解析、多智能体并行编排、规则兜底引擎）
  - `apps/server/src/routes/ai.ts`
  - `apps/mobile/src/features/ai-intake/`
- **核心职责**：
  1. 实现引导式多轮追问引擎（支持按活动类型动态出题、多选叠加自填、空输入拦截、答题锁定与回显汇总）；
  2. 实现多智能体协同管道：任务拆解（Planner）→ 并行执行路线/预算/偏好/气象子代理 → 约束校验器硬校验与自动修正回路，并输出可视化执行步骤给客户端；
  3. 封装 OpenAI 兼容模型适配层（默认对接 DeepSeek，可通过配置切换任意兼容模型）、公开攻略搜索工具与用户粘贴链接的安全元信息解析；
  4. 保证无外部密钥或网络故障时自动切换确定性规则引擎，完整产出结构化方案与来源标注。

### 泳道 C · 行程引擎、预算与版本内核
- **独占路径**：
  - `packages/domain/src/itinerary/`（单源预算计算器、路线距离/耗时汇总、应急分支生成）
  - `packages/domain/src/versioning/`（不可变 Commit、短哈希、字段级 Diff、双分支、无损回滚与暂存合并）
  - `packages/domain/src/schedule/`（个人日程避撞与历史复盘偏好提取）
  - `apps/server/src/routes/itinerary.ts` & `versions.ts`
  - `apps/mobile/src/features/itinerary-version/`
  - `apps/mobile/src/system/maps.ts` & `calendar.ts`
- **核心职责**：
  1. 实现预算单一事实源计算器，确保全站所有入口的金额总计、分项占比与超支提醒绝对同步；
  2. 实现通用类 Git 版本管理引擎：支持任意活动的版本提交、分支创建与切换（主方案 / 应急备选）、结构化增删 Diff、非破坏性回滚与一键恢复；
  3. 接入开放气象服务（Open-Meteo）并驱动恶劣天气应急重排；
  4. 实现离线可用的矢量路线拓扑图、可选在线地图视图与一键唤起外部导航应用；
  5. 实现经用户授权的手机系统日历读取（个人空闲时段校验）与确认行程一键写入。

### 泳道 D · 平台底座、实时协同与执行闭环
- **独占路径**：
  - `packages/domain/src/types/`（共享契约牵头维护）
  - `packages/domain/src/consensus/`（同维度答案集合比对、真/伪冲突分级、互斥投票归约）
  - `apps/server/src/db/`、`auth/`、`realtime/`
  - `apps/server/src/routes/auth.ts`、`friends.ts`、`activities.ts`、`group.ts`、`negotiate.ts`、`todos.ts`、`privacy.ts`
  - `apps/mobile/src/features/auth-friends/`、`collab-todo/`、`profile-privacy/`
  - `apps/mobile/src/services/`（HTTP 客户端、WebSocket 同步管理器、全局状态 Store）
  - `apps/mobile/src/system/notifications.ts`、`share.ts`、`deviceBridge.ts`
- **核心职责**：
  1. 维护工作区配置、SQLite 持久化表结构、密码安全哈希与 JWT 鉴权、活动成员越权校验及 WebSocket 房间实时广播；
  2. 实现真实账号体系、用户搜索、好友申请流转、邀请链接真实复制/系统分享及邀请码入群；
  3. 实现实时群聊、群内协同问答收集、冲突分级卡与数据库事务级互斥二选一投票、暂存提案全员确认转正；
  4. 实现待办全生命周期（增删改、完成、延后、指派）、本地推送提醒调度与跨页面计数红点实时同步；
  5. 实现隐私授权控制、全量 JSON 数据导出、活动彻底删除与可扩展的厂商原生能力桥接接口。

---

## 三、防阻塞并行协作机制

### 1. 契约先行（Contract-First）
- **接口与类型契约**：泳道 D 在首个迭代节点先落地 `packages/domain/src/types/` 与基础 REST/WS 桩，泳道 B/C 评审签字后即冻结主字段，后续字段增量保持向后兼容。
- **组件 Props 契约**：泳道 A 先交付 `design-system` 原子组件与核心卡片 Props 定义；在真实后端未就绪前，泳道 A 可用本地临时 Mock（不入库或仅限开发预览态）独立打磨视觉，联调期无缝切换真实 Store。

### 2. 跨泳道变更规则
- 任一成员需要修改他人独占目录下的代码时，**不直接跨界提交**，通过简短 Issue 或群内说明由对应 Owner 修改并合入；
- 修改 `packages/domain/src/types/` 或根目录 `package.json` 前需在全员同步，确保不会破坏其他泳道编译。

---

## 四、分阶段里程碑与完成定义（DoD）

| 里程碑 | 核心目标 | 全部泳道共同 DoD（完成定义） |
| :--- | :--- | :--- |
| **M1 · 底座与契约冻结** | 跑通工程骨架、共享类型、领域纯算法与静态 UI 壳 | `npm run typecheck` 通过；领域内核单测覆盖预算、版本、互斥投票与冲突分级；客户端可正常渲染 5 大主导航与核心卡片 |
| **M2 · 主闭环端云联调** | 账号好友、引导式追问、实时群聊、投票、版本回滚、待办全部落库并经 WS 同步 | 多端实时联机走通「建局 → 追问生成 → 邀友入群 → 协同问答 → 投票转正 → 回滚对比 → 待办联动」无阻断报错 |
| **M3 · 外部能力与设备集成** | 接入真实大模型/搜索/实时气象与自动降级；接入本地通知、系统日历、外部导航与隐私导出 | 配 Key 走真实外部接口，断网/无 Key 自动降级并诚实标明来源；真机验证通知、日历与分享链路 |
| **M4 · 质量加固与真实试用** | 全量自动化回归、边界故障演练、多机型适配与小群体真实试用迭代 | 全部自动化单测与集成测试 100% 通过；修复真实用户试用反馈的交互与同步边界问题；主干随时可打包发布 |
