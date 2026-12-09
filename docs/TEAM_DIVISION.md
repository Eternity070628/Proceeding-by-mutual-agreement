# 《合意成行 · AGREE · THEN GO》四人并行分工手册

> 本手册对齐《合意成行》项目计划书第 11 章与 Monorepo 目录架构，确保 4 位成员在 **12 月 24 日 MVP 冻结** 与 **1 月 15 日初赛提交** 前高效并行、零代码冲突。

---

## 一、成员名单与角色总览

| 编号 | 姓名（待补入） | 核心角色 | Git 分支前缀 | 核心负责闭环 |
| :---: | :---: | :--- | :--- | :--- |
| **1 号** | `待确认` | **前端 UI 与交互设计（专职）** | `feat/ui-*` | 全套「清爽现代旅志风」设计规范、组件库、导航壳与 12 页面静态交互 |
| **2 号** | `待确认` | **AI 引擎与协同问答** | `feat/ai-*` | AI 对话页、Grill Me 追问（4 题个人 / 3 题群聊）、NEXUS 多智能体与 DeepSeek+搜索层 |
| **3 号** | `待确认` | **行程、路线与类 Git 版本引擎** | `feat/version-*` | 行程时间线、混合路线图、单源预算、类 Git 双分支与回滚、实时天气与系统日历 |
| **4 号** | `待确认` | **账号协同、协商投票与待办（底座）** | `feat/collab-*` | Monorepo/SQLite/WS 底座、注册登录与好友、邀请群聊、差异卡与互斥投票、待办同步与隐私中心 |

---

## 二、独占代码目录与详细任务清单

### 1 号 · 前端 UI 与交互设计（专职）
- **独占目录**：
  - `apps/mobile/src/design-system/`（`theme.ts`、通用卡片、按钮、徽章、表单、弹窗）
  - `apps/mobile/app/`（Expo Router 路由壳与导航布局）
- **具体交付**：
  1. 制定并维护「清爽现代旅志风（Modern Travel Editorial）」视觉 Tokens（色板、字号、圆角、阴影、间距，**彻底脱离旧 HTML 灰绿样式**）；
  2. 实现核心通用组件：`FloatingTabBar`（悬浮胶囊底栏 + 未读角标）、`FloatingAiOrb`（渐变悬浮 AI 球）、`ProvenanceBadge`（诚实数据源徽章）、`ConfirmSheet`（敏感操作二次确认弹窗）、`StatusPill`、`EmptyErrorState`；
  3. 搭建全部 12 个页面（登录、注册、首页、行程、群聊、协商、我的、AI 对话、版本历史、待办提醒、邀请、好友管理、隐私中心）的展示层与动效；
  4. 为 2 / 3 / 4 号提供清晰稳定的组件 Props 契约（详见 `docs/UI_DESIGN_SPEC.md`）；
  5. 负责多机屏幕适配走查与 3 分钟演示视频视觉录制。

### 2 号 · AI 引擎与协同问答
- **独占目录**：
  - `packages/domain/src/mindmap/grill.ts`（个人 4 题 & 群聊 3 题状态机、多选+自填约束归类）
  - `packages/domain/src/validation/conflictValidator.ts`（时间/预算/地点交付前硬校验）
  - `apps/server/src/nexus/`（`llmProvider.ts`、`externalAdapters.ts`、`orchestrator.ts`、`ruleFallback.ts`）
  - `apps/server/src/routes/ai.ts`
  - `apps/mobile/src/features/ai-grill/`
- **具体交付**：
  1. 实现 AI 对话页逻辑：从悬浮 AI 球或首页目标框直入，目标文案自动带入首条用户消息；
  2. 实现 **Grill Me 4 题个人追问**（玩什么 / 节奏 / 饮食 / 时间）：多选 + 自填窗口（单独或叠加均算数）+ 空答提示拦截 + 提交锁定回显「你选了：……」；
  3. 实现全部答完后的用户汇总复述气泡，并调用 NEXUS 现场生成随答案变化的方案，附「查看行程」「去协商」入口；
  4. 实现 **NEXUS 多智能体编排**：Planner 拆解 → Route / Budget / Social / Weather 4 个 Agent 并行 → 冲突校验不合格自动重规划，向前端返回 `NexusTraceStep[]` 实时展示进度；
  5. 接入 OpenAI 兼容统一模型层（默认 DeepSeek，可一键切换通义千问/豆包）+ Tavily 攻略搜索 & 小红书/抖音链接解析（不走爬虫）+ 无 Key 自动降级规则引擎。

### 3 号 · 行程、路线与类 Git 版本引擎
- **独占目录**：
  - `packages/domain/src/citypilot/`（`budget.ts`、`route.ts`、`planB.ts`）
  - `packages/domain/src/versioning/gitEngine.ts`（Commit / ShortHash / Branch / Diff / Non-destructive Rollback / Staging 合并）
  - `packages/domain/src/dayflow/`（个人日程防撞、复盘沉淀提取）
  - `apps/server/src/routes/versions.ts` & `itinerary.ts`
  - `apps/mobile/src/features/itinerary-git/`
  - `apps/mobile/src/system/maps.ts` & `calendar.ts`
- **具体交付**：
  1. 实现**预算单源计算器 `computeBudgetSummary()`**，保证首页、行程页头标、预算明细进度条、版本历史对比全部消费同一派生数字；
  2. 实现**通用类 Git 版本引擎**：支持 `main` / `plan-b` 双分支、`v1–v3` 及任意新建活动的版本链、字段级红绿 Diff、暂存区待确认项转 Commit、非破坏性回滚与「撤销回滚 / 恢复最新版」；
  3. 实现**混合路线图**：离线必可用的 SVG 交互矢量路线拓扑图 + 可选高德地图 WebView + 一键拉起高德/百度/系统地图外部导航；
  4. 接入免 Key 的 **Open-Meteo 实时天气**（含断网降级与来源标注）及雨天 Plan B 局部重规划；
  5. 实现 `expo-calendar` 系统日历授权读取（DAYFLOW 避撞）与确认后一键写入行程。

### 4 号 · 账号协同、协商投票与待办（兼仓库底座）
- **独占目录**：
  - `packages/domain/src/types/index.ts`（共享类型契约牵头）
  - `packages/domain/src/mindmap/negotiation.ts`（差异识别真/伪冲突 + 二选一原子互斥投票）
  - `apps/server/src/db/`（SQLite 建表、事务、可重置「湖畔慢行日」演示局种子）
  - `apps/server/src/auth/` & `realtime/wsHub.ts`
  - `apps/server/src/routes/auth.ts`、`friends.ts`、`activities.ts`、`group.ts`、`negotiate.ts`、`todos.ts`、`privacy.ts`
  - `apps/mobile/src/features/auth-friends/`、`collab-todo/`、`dayflow-mine/`
  - `apps/mobile/src/services/`（HTTP/WS 客户端与全局状态 Store）
  - `apps/mobile/src/system/notifications.ts` & `oppoBridge.ts`
- **具体交付**：
  1. 搭建 Monorepo、Node 24 `node:sqlite`、JWT 鉴权（scrypt 加密）、WebSocket 房间广播与可一键重置的「湖畔慢行日」演示局；
  2. 实现完整**账号注册/登录 + 真实好友搜索/申请/好友列表 + 邀请页（真实剪贴板复制 + 系统分享 + 邀请码入群）**；
  3. 实现**群聊实时消息 + 3 题群内协同问答收集 + AI 差异识别（严格区分真冲突与伪冲突）** + 演示视角切换抽屉；
  4. 实现**协商页二选一互斥原子投票**（数据库事务强制一人一票、改选票数精准回退）、折中项全员确认触发新版本、Plan B 采纳/驳回；
  5. 实现**待办提醒全链路**（新增/完成/延后/删除 + `expo-notifications` 本地定时通知 + 首页/行程/铃铛计数实时同步）；
  6. 实现**隐私与用户可控中心**（权限开关、一键导出 JSON、永久删除活动记录）及面向复赛的 **OPPO 开放能力桥接抽象层**。

---

## 三、模块间交接契约（避免互相阻塞）

| 上游 | 下游 | 交接物 | 约定时间 |
| :--- | :--- | :--- | :--- |
| 4 号 | 全员 | `packages/domain/src/types/index.ts` 与 Mock/种子接口契约 | 第 1 天 |
| 1 号 | 2 / 3 / 4 号 | `design-system` 基础组件库与页面 Props 定义（见 `docs/UI_DESIGN_SPEC.md`） | 第 2–3 天 |
| 2 号 | 3 / 4 号 | NEXUS 输出的标准 `PlanSnapshot` 与 `ConflictItem[]` 结构 | 第 5 天 |
| 3 号 | 1 / 4 号 | `computeBudgetSummary()` 与 `VersionRepoState` 派生 Hooks | 第 5 天 |
| 4 号 | 1 / 2 / 3 号 | WebSocket 事件订阅 Hook (`useActivitySync`) 与全局 ActivityStore | 第 4 天 |

---

## 四、四阶段时间线与冻结标准

| 阶段 | 时间 | 核心里程碑 | 负责人协同重点 |
| :--- | :--- | :--- | :--- |
| **一、底座与原型定版** | 12/8 – 12/13 | 规范定版、Monorepo 骨架、静态 UI 与领域单测跑通 | 1 号出全套静态页；4 号出底座与种子；2/3 号跑通纯领域引擎 |
| **二、真实能力接入** | 12/14 – 12/20 | DeepSeek/搜索/天气真接口接入、SQLite 落库、WS 实时协同 | 2 号联调 NEXUS；3 号联调路线/日历/版本；4 号联调真多人投票与待办 |
| **三、全链路联调冻结** | 12/21 – 12/24 | 首发场景全流程联调 + 验收清单专项测试；**12/24 MVP 冻结** | 重点回归 `v1 ¥337 ↔ v3 ¥286` 一致性、互斥投票与待办红点同步 |
| **四、材料与提交** | 12/25 – 1/15 | 真实 3–8 人小群体试用反馈、演示视频、答辩与提交包（**1/15 18:00 截止**） | 1 号录演示画面；2/3 号写技术/创新报告；4 号汇总试用指标与测试报告 |
