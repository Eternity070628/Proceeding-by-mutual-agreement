# 《合意成行 · AGREE · THEN GO》系统架构设计文档

> 本文档完整定义《合意成行》的五层架构、数据库模型、NEXUS 多智能体编排、类 Git 行程版本内核、单源预算机制以及系统级能力集成策略，可作为团队编码设计与参赛《技术研究报告》《项目开发文档》的直接母本。

---

## 一、五层分层架构（分层合，非平铺合）

系统将 **LifeOS、NEXUS、DAYFLOW、MINDMAP、CITYPILOT** 收束为同一产品的五层职责边界，层与层之间仅传递三类标准化对象：**约束集（`ConstraintSet`）**、**候选方案与版本快照（`PlanSnapshot / PlanCommit`）**、**变更事件（`ChangeEvent`）**。

```mermaid
flowchart TB
  subgraph LifeOS["产品壳 · LifeOS (apps/mobile)"]
    UI["清爽现代旅志风移动端 App · Expo Router (5大Tab + 独立页)"]
    SYS["系统能力桥接 · 通知 / 日历 / 剪贴板 / 外部地图 / OPPO桥接抽象"]
  end

  subgraph Domain["共享领域内核 (packages/domain · 零框架依赖)"]
    DAYFLOW["个人日常层 · DAYFLOW (日程避撞 / 偏好沉淀 / 复盘提取)"]
    MINDMAP["社交协同层 · MINDMAP (追问状态机 / 真伪冲突识别 / 互斥投票)"]
    CITYPILOT["出行场景层 · CITYPILOT (预算单源计算 / 路线统计 / 雨备生成)"]
    GIT["类 Git 版本内核 (Commit / ShortHash / Diff / 分支 / 非破坏回滚)"]
  end

  subgraph Server["端云协同服务 (apps/server · Fastify + Node SQLite + WS)"]
    API["REST API + JWT 鉴权 + 成员越权拦截 + WebSocket 房间广播"]
    NEXUS["底层引擎 · NEXUS (Planner + 路线/预算/社交/天气 4并行Agent + 冲突校验)"]
    ADAPT["外部能力适配层 · DeepSeek(OpenAI兼容) / Tavily搜索 / Open-Meteo / 规则兜底"]
    SQLITE[("Node 24 node:sqlite (WAL 模式 + 原子事务)")]
  end

  UI <-->|"ConstraintSet / PlanCommit / ChangeEvent"| API
  UI --> SYS
  UI --> Domain
  API --> NEXUS
  API --> Domain
  NEXUS --> ADAPT
  API <--> SQLITE
```

### 层级职责与技术落点

| 层级 | 来源方向 | 代码目录 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **产品壳** | LifeOS | `apps/mobile` | 单手操作交互、个人账号与隐私控制、系统能力桥接、数据源诚实标识 |
| **底层引擎** | NEXUS | `apps/server/src/nexus` | 目标拆解、多智能体并行规划、冲突校验与异常局部重规划、模型可替换 |
| **个人日常层** | DAYFLOW | `packages/domain/src/dayflow` | 个人日程与可用时段管理、系统日历避撞、历史复盘沉淀为可复用约束 |
| **社交协同层** | MINDMAP | `packages/domain/src/mindmap` | 个人 4 题 & 群聊 3 题结构化追问、同字段集合差异比对、二选一原子投票与暂存挂起 |
| **出行场景层** | CITYPILOT | `packages/domain/src/citypilot`<br>`packages/domain/src/versioning` | 真实站点路线拓扑、预算单源派生、天气感知与 `plan-b` 雨备分支、类 Git 版本管理 |

---

## 二、八步核心闭环端云时序

```mermaid
sequenceDiagram
  autonumber
  actor U1 as 发起人 (Mobile)
  participant API as Fastify + WS Server
  participant NX as NEXUS 多智能体引擎
  actor U2 as 同行好友 (Mobile / 演示队友)

  U1->>API: 1. 输入目标 + 完成 Grill Me 4 题追问 (多选+自填)
  API->>NX: 2. 组装 ConstraintSet 交给 Planner 拆解
  NX->>NX: 3. 并行调用 路线/预算/社交/天气 4 个 Agent
  NX->>NX: 4. ConflictValidator 校验时间/预算/地点，不合格自动重规划
  NX-->>API: 返回 PlanSnapshot + NexusTrace + DataProvenance
  API-->>U1: 落库生成 v1 Commit 并推送前端展示
  U1->>API: 5. 邀请好友入群 (真实好友 / 复制邀请码)
  U2->>API: 6. 加入群聊并完成群内 3 题协同问答
  API->>NX: 自动执行同字段集合比对 (真冲突 vs 伪冲突)
  API-->>U1: WS 广播差异卡 (真冲突带二选一投票，伪冲突标可兼容)
  API-->>U2: WS 同步差异卡
  U1->>API: 7. 成员二选一互斥投票 + 全员确认折中项 (事务原子更新)
  API-->>U1: 暂存变更转正为新版本 Commit (如 v3) + 自动拆分待办提醒
  U1->>API: 8. 触发天气预警 / 回滚对比 / 切 plan-b 分支 / 活动复盘沉淀
  API-->>U1: 非破坏回滚与全站预算/待办计数即时同步
```

---

## 三、数据模型与 SQLite ER 设计

后端采用 **Node.js 24 原生内置 `node:sqlite`（`DatabaseSync`）**，开启 `PRAGMA journal_mode = WAL` 与 `PRAGMA foreign_keys = ON`，零外部数据库安装与 C++ 编译依赖，单事务内保障投票互斥与版本切换原子性。

```mermaid
erDiagram
  USERS ||--o{ FRIEND_REQUESTS : sends_receives
  USERS ||--o{ FRIENDSHIPS : has
  USERS ||--o{ ACTIVITIES : owns
  ACTIVITIES ||--o{ ACTIVITY_MEMBERS : contains
  USERS ||--o{ ACTIVITY_MEMBERS : joins
  ACTIVITIES ||--o{ PLAN_COMMITS : versions
  ACTIVITIES ||--o{ PENDING_PROPOSALS : stages
  ACTIVITIES ||--o{ AI_MESSAGES : records
  ACTIVITIES ||--o{ GROUP_MESSAGES : chats
  ACTIVITIES ||--o{ GROUP_GRILL_ANSWERS : collects
  ACTIVITIES ||--o{ CONFLICTS : detects
  CONFLICTS ||--o{ VOTE_GROUPS : negotiates
  VOTE_GROUPS ||--o{ VOTE_BALLOTS : casts
  ACTIVITIES ||--o{ TODOS : tracks

  USERS {
    text id PK
    text phone UK
    text email UK
    text password_hash
    text nickname
    text avatar_color
    text privacy_settings_json
    text dayflow_json
    text preferences_json
    text recaps_json
  }

  ACTIVITIES {
    text id PK
    text title
    text date_label
    text city
    integer budget_cap
    text invite_code UK
    text owner_id FK
    integer is_demo
    text active_branch
    text active_commit_id
    text latest_main_commit_id
  }

  PLAN_COMMITS {
    text id PK
    text activity_id FK
    text version_label
    text short_hash
    text parent_id
    text branch_name
    text author_name
    text message
    text diff_json
    text snapshot_json
    text provenance_json
    text created_at
  }

  VOTE_BALLOTS {
    text id PK
    text vote_group_id FK
    text user_id
    text option_id
    text updated_at
  }
```

### 关键数据表约束要点
- **`users`**：`phone` 与 `email` 各自唯一索引，允许手机号或邮箱任一方式注册；密码经 `crypto.scrypt` 加 16 字节随机盐存储。
- **`plan_commits`**：**不可变表**（只追加 `INSERT`，不执行 `UPDATE`/`DELETE` 历史快照）；字段 `snapshot_json` 完整保存该版本的站点、接驳、预算明细、总距离、强度与天气备注。
- **`pending_proposals`**：保存尚未全员同意的折中项（含 `approver_ids_json` 与 `required_member_ids_json`）；仅当全员确认后，在事务内将其应用并插入一条新的 `plan_commits` 记录，同时标记提案状态为 `merged`。
- **`vote_ballots`**：强制 `UNIQUE(vote_group_id, user_id)` 复合唯一约束，从数据库物理层面杜绝同一人在互斥二选一投票组中同时投满两个对立选项。
- **`activity_members`**：包含 `is_simulated`（0 = 真实用户，1 = 演示模拟队友），在所有 API 响应中显式透传给前端做诚实标注。

---

## 四、NEXUS 多智能体引擎与双模降级设计

### 1. 编排流水线
1. **PlannerAgent**：结合用户目标文本、个人 4 题 Grill Me 答案（含自填长尾句语义归类）、DAYFLOW 个人日程与历史习惯，产出标准 `ConstraintSet`（显式区分 `mustHave` 硬约束与 `niceToHave` 软偏好），拆分 4 个并行任务。
2. **四方并行执行（`Promise.all`）**：
   - **RouteAgent（路线）**：规划景点/餐厅顺序、公共交通线路与**乘车方向防坐反提示**、估算分段耗时与总移动距离；
   - **BudgetAgent（预算）**：逐项估算餐饮、门票（支持学生票优化）、交通与机动余量；
   - **SocialAgent（社交）**：融合群内多人偏好与忌口（例如不辣、怕晒、体力一般、想拍照）；
   - **WeatherAgent（天气）**：调用免 Key 的 **Open-Meteo** 实时天气预报获取目标日期降雨概率与气温；若存在降雨风险，自动预生成 `plan-b` 雨备方案骨架。
3. **ConflictValidator（硬校验与自动重规划）**：
   - 校验项：① 站点时段无重叠倒挂；② `computeBudgetSummary(snapshot).perPersonTotal <= budgetCap`；③ 站点间移动耗时合理且不碰撞发起人 DAYFLOW 忙碌时段。
   - 若校验不通过（例如初版超预算），记录一次校验轨迹并自动触发一轮局部重规划（或显式返回可对比的初版与优化版）。

### 2. 统一可替换模型层与攻略搜索层
- **LLMProvider 抽象**：基于标准 OpenAI Chat Completions JSON 协议封装，通过 `.env` 的 `LLM_BASE_URL`、`LLM_MODEL`、`DEEPSEEK_API_KEY` 默认接入 **DeepSeek**，改配置即可零代码切换至通义千问（Qwen）或豆包。
- **攻略来源（严守答辩口径，不走爬虫）**：
  - 路线 A：配置 `TAVILY_API_KEY` 后调用 Tavily Search API 按关键词检索公开攻略标题与正文摘要，交由 DeepSeek 按严格 JSON Schema 汇总为站点与预算建议；
  - 路线 B：用户在 AI 对话框粘贴小红书/抖音/网页链接与附注，服务端安全解析链接元信息并交由 DeepSeek 结构化提取，不模拟登录、不绕过风控、不爬站。
- **双模无感降级**：未配置 Key、额度耗尽、网络超时（`15s`）或 JSON 校验失败时，无缝回退到确定性高保真规则引擎，并通过 `provenance.source = 'rule-engine'` 诚实告知前端。

---

## 五、类 Git 版本引擎与预算单源一致性设计

### 1. 预算单一事实源（Budget SSOT）
`packages/domain/src/citypilot/budget.ts` 暴露唯一计算函数 `computeBudgetSummary(snapshot)`：
- **输入**：当前生效版本的 `PlanSnapshot.budgetLines`（餐饮明细、门票明细、交通明细）与 `budgetCap`（人均上限，如 `¥300`）。
- **输出**：
  - `foodTotal`、`ticketTotal`、`transportTotal`
  - `perPersonTotal = foodTotal + ticketTotal + transportTotal`
  - `remaining = budgetCap - perPersonTotal`（负值即超支额，如 `v1` 为 `-37`）
  - `isOverBudget = remaining < 0`
  - 各分项占比宽度 `foodPct`、`ticketPct`、`transportPct`、`bufferPct`
- **强一致保证**：首页总览、行程头标、行程预算明细条、版本历史对比均直接读取该派生值，绝不各自维护独立金额字段。

### 2. 类 Git 版本状态机
- 每个活动维护 `activeBranch`（`main` | `plan-b`）、`activeCommitId`、`latestMainCommitId`。
- **回滚（`rollbackToCommit`）**：不删任何新版本，只切换 `activeCommitId`；前端检测到 `activeBranch === 'main' && activeCommitId !== latestMainCommitId` 时，自动在行程页与版本历史页顶部显示「已回滚至 `vX` · 一键恢复最新版 `v3`」。
- **双分支切换（`switchBranch`）**：`main` 与 `plan-b` 各自维护独立 Commit 链，切到 `plan-b` 立即应用雨天重排行程，切回 `main` 恢复原方案零损耗。
- **字段级 Diff（`diffPlanSnapshots`）**：自动比较父子快照的人均花费、总移动距离、强度、变更站点与新增执行清单，生成带 `+` / `−` / `=` 符号的对比行。

---

## 六、移动端系统能力集成与 OPPO 复赛扩展桥接

所有原生能力统一封装在 `apps/mobile/src/system/`，并自带 `Platform.OS === 'web'` 降级：

| 系统能力 | 封装文件 | 实现机制 | 用户可控门禁与降级 |
| :--- | :--- | :--- | :--- |
| **本地定时通知** | `notifications.ts` | `expo-notifications` 调度待办提醒 | 隐私设置可随时关闭；Web 端降级为应用内顶部提醒横幅 |
| **系统日历读写** | `calendar.ts` | `expo-calendar` 读取忙碌时段（DAYFLOW）与写入最终行程 | 写入前必弹 `ConfirmSheet` 授权；拒绝权限或 Web 端仅读写应用内日程 |
| **混合路线与导航** | `maps.ts` | 离线 SVG 矢量拓扑图 + 可选高德 WebView + `Linking.openURL` 唤起高德/百度/系统地图 | 无高德 Key 时默认完整可用的交互矢量拓扑图 |
| **剪贴板与系统分享** | `share.ts` | `expo-clipboard` + RN `Share.share` | 复制邀请文案后立即回显「已复制」，失败提供手动复制兜底 |
| **OPPO 开放能力预留** | `oppoBridge.ts` | 抽象 `OppoNfcTapShareBridge`（碰一碰入群）、`OppoHealthBridge`（步数体力参考）、`OppoInterconnectBridge`（跨端同步） | 当前返回 `status: 'adapter-ready-awaiting-native-build'`，绝不伪造硬件回调；复赛接 OPPO 原生构建直接替换实现 |
| **隐私导出与删除** | `privacy` 模块 | 导出当前用户全部活动/版本/待办为完整 JSON；支持一键永久删除指定活动全部关联表记录 | 删除前强制二次确认弹窗，删除后立即清空本地与服务端关联数据 |
