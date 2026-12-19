# 系统总体架构设计文档

> 本文档从软件工程与分布式状态一致性的视角，阐述 **合意成行（AgreeThenGo）** 的架构分层、限界上下文划分、关系型数据模型、多智能体规划流水线、类 Git 版本内核以及移动端原生集成策略。

---

## 一、设计动机与架构原则

群体活动规划在现有工具中反复失败，根源并非“找不到攻略”，而是存在四类结构性工程难题：
1. **非结构化输入难以计算**：偏好、时间窗、预算上限与忌口散落在自由聊天中，无法直接比对冲突；
2. **决策与执行状态割裂**：讨论出的修改没有版本边界，改乱后无法追溯回退，预算数字在多个视图间极易失真；
3. **并发协商缺乏原子性**：多人同时改选或表态容易产生重复计票、覆盖彼此改动或未达成一致就悄然生效；
4. **外部智能与数据服务存在不确定性**：大模型延迟、输出格式波动、搜索与气象接口超时不能阻断核心协作流程。

围绕上述问题，系统确立四项核心架构原则：
- **领域内核纯净化与同构共享**：把最容易出错的预算加总、冲突分级、互斥投票与版本演进沉淀为无框架依赖的纯 TypeScript 领域包，前后端共享同一套规则。
- **服务端权威写入 + 实时增量广播**：一切共享状态变更以服务端 SQLite 事务为准，提交后通过 WebSocket 向房间广播，避免多端各自维护弱一致缓存。
- **版本不可变与派生单一事实源**：历史方案只追加不改写，所有派生数值（人均花费、余量、超支态、移动总距）永远从当前生效版本快照实时算出。
- **外联能力可插拔与优雅熔断**：模型提供方、攻略搜索、气象与地图均通过抽象接口接入，异常时自动降级至确定性规则引擎并透明标注数据来源。

---

## 二、总体分层与限界上下文

```mermaid
flowchart TB
  subgraph Client["客户端应用层 (apps/mobile · React Native + Expo Router)"]
    UI["设计系统与页面交互 (Modern Travel Editorial)"]
    STATE["客户端会话与房间状态 Store (HTTP + WebSocket 同步)"]
    BRIDGE["设备能力桥接层 (本地通知 / 系统日历 / 地图意图 / 分享 / OEM扩展接口)"]
  end

  subgraph Domain["共享领域内核 (packages/domain · 零框架依赖)"]
    BC_SCH["schedule · 个人日程防撞与复盘偏好提取"]
    BC_INT["intake · 引导式问答状态机与约束集归类"]
    BC_CON["consensus · 群体差异分级与互斥投票归约"]
    BC_ITN["itinerary · 预算单一事实源与路线统计"]
    BC_VER["versioning · 不可变提交、分支与无损回滚"]
    BC_VAL["validation · 时间 / 预算 / 地点硬约束校验"]
  end

  subgraph Server["服务端应用层 (apps/server · Fastify + Node 24)"]
    GW["REST API 网关 + JWT 鉴权 + 成员权限守卫"]
    WS["WebSocket 房间广播中心 (心跳 / 序号 / 断线补拉)"]
    ORCH["多智能体规划编排器 (Planner -> 4并行子代理 -> 校验修正回路)"]
    EXT["外部能力适配层 (OpenAI兼容LLM / 搜索与链接解析 / Open-Meteo / 规则引擎)"]
    DB[("Node SQLite (WAL + 外键约束 + 原子事务)")]
  end

  UI --> STATE
  UI --> BRIDGE
  STATE <-->|"REST + WS"| GW
  STATE <-->|"实时事件流"| WS
  STATE --> Domain
  GW --> ORCH
  GW --> Domain
  GW --> WS
  ORCH --> EXT
  ORCH --> Domain
  GW <--> DB
```

### 各层职责边界
1. **客户端应用层（`apps/mobile`）**：聚焦单手交互体验、本地凭证安全存储、离线/弱网友好提示、敏感操作二次确认以及手机设备能力调用。不持有第三方 AI 密钥，不执行权威计票或版本持久化。
2. **共享领域内核（`packages/domain`）**：封装 6 个高内聚纯函数子域。所有函数无 I/O、无全局可变态、输入输出均可序列化，天然支持高覆盖率属性测试与边界测试。
3. **服务端应用层（`apps/server`）**：负责用户鉴权与好友关系、活动房间访问控制、多智能体异步编排、事务落库与 WebSocket 实时分发。

---

## 三、数据库建模与事务一致性

后端直接采用 **Node.js 24 原生 `node:sqlite`（`DatabaseSync`）**，启动时强制启用：
- `PRAGMA journal_mode = WAL;`（读写并发不互锁）
- `PRAGMA foreign_keys = ON;`（外键级联一致性）
- `PRAGMA busy_timeout = 5000;`（并发写入优雅排队）

### 核心实体关系（ER）

```mermaid
erDiagram
  USERS ||--o{ FRIEND_REQUESTS : initiates
  USERS ||--o{ FRIENDSHIPS : connects
  USERS ||--o{ ACTIVITIES : owns
  ACTIVITIES ||--o{ ACTIVITY_MEMBERS : enrolls
  USERS ||--o{ ACTIVITY_MEMBERS : participates
  ACTIVITIES ||--o{ PLAN_COMMITS : snapshots
  ACTIVITIES ||--o{ PENDING_PROPOSALS : stages
  ACTIVITIES ||--o{ AI_MESSAGES : logs
  ACTIVITIES ||--o{ GROUP_MESSAGES : exchanges
  ACTIVITIES ||--o{ GROUP_ANSWERS : gathers
  ACTIVITIES ||--o{ CONFLICTS : surfaces
  CONFLICTS ||--o{ VOTE_GROUPS : resolves
  VOTE_GROUPS ||--o{ VOTE_BALLOTS : tallies
  ACTIVITIES ||--o{ TODOS : tracks

  USERS {
    text id PK
    text phone UK
    text email UK
    text password_hash
    text nickname
    text avatar_color
    text bio
    text privacy_settings_json
    integer privacy_revision
    text privacy_revisions_json
    text schedule_json
    text preferences_json
    text recaps_json
    text created_at
  }

  ACTIVITIES {
    text id PK
    text title
    text category
    text date_label
    text city
    integer budget_cap
    text invite_code UK
    text owner_id FK
    text active_branch
    text active_commit_id
    text latest_main_commit_id
    integer event_seq
    text created_at
  }

  ACTIVITY_MEMBERS {
    text activity_id PK
    text user_id PK
    text role
    integer confirmed
    text constraints_json
    text joined_at
  }

  PLAN_COMMITS {
    text id PK
    text activity_id FK
    text version_label
    text short_hash
    text parent_id
    text branch_name
    text author_id FK
    text author_name
    text message
    text diff_json
    text snapshot_json
    text provenance_json
    text created_at
  }

  PENDING_PROPOSALS {
    text id PK
    text activity_id FK
    text title
    text summary
    text proposed_patch_json
    text approver_ids_json
    text required_member_ids_json
    text status
    text created_at
  }

  VOTE_BALLOTS {
    text id PK
    text vote_group_id FK
    text user_id FK
    text option_id
    text updated_at
  }

  TODOS {
    text id PK
    text activity_id FK
    text title
    text detail
    text due_label
    text due_at_iso
    text remind_offset
    text assignee_name
    integer is_soon
    integer done
    integer snooze_count
    text created_at
  }
```

### 关键并发与完整性约束
- **用户凭证**：`phone` 与 `email` 独立建唯一索引（允许二选一注册）；口令以 `crypto.scrypt` 加 16 字节随机盐派生存储。
- **活动访问隔离**：除登录注册与健康检查外，一切活动下属路由统一经过 `requireActivityMember` 守卫，核验 `(activity_id, user_id)` 存在于 `activity_members`。
- **互斥投票唯一性**：`vote_ballots` 强制 `UNIQUE(vote_group_id, user_id)`，投票、改选、撤票均在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内执行，彻底杜绝并发双投或计数漂移。
- **事件单调序号**：`activities.event_seq` 在每次房间状态变更事务中原子自增并随 WebSocket 广播，客户端借此识别乱序消息与断线重连后的增量补拉点。

---

## 四、多智能体规划编排与熔断降级

### 1. 编排执行流水线

```mermaid
flowchart LR
  IN["目标 + 引导式追问答案 + 个人日程偏好"] --> PLANNER["Planner 任务拆解"]
  PLANNER --> R["Route 子代理\n路线顺序与换乘"]
  PLANNER --> B["Budget 子代理\n分项费用估算"]
  PLANNER --> S["Preference 子代理\n群体偏好与忌口融合"]
  PLANNER --> W["Weather 子代理\nOpen-Meteo 实时预报"]
  R --> MERGE["方案整合器"]
  B --> MERGE
  S --> MERGE
  W --> MERGE
  MERGE --> VAL{"确定性约束校验器\n时间 / 预算 / 地点 / 日程"}
  VAL -->|"未通过 (最多重规划 1 次)"| REPAIR["局部定向修正"]
  REPAIR --> VAL
  VAL -->|"通过 / 标明残余告警"| OUT["标准 PlanSnapshot + 执行轨迹 + 来源元信息"]
```

### 2. 模型可替换性与合规外部信息接入
- **统一 LLM 适配层（`LLMProvider`）**：基于标准 OpenAI Chat Completions 协议实现，默认指向 DeepSeek，通过配置 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_PROVIDER_NAME` 可零代码切换至任意兼容服务。所有规划输出要求结构化 JSON，并经 Zod Schema 严格反序列化。
- **攻略检索与链接解析**：
  - 配置公开搜索 API Key（如 Tavily）时，先按城市与活动主题检索公开网页摘要，再由模型归纳为标准站点候选；
  - 用户在对话中粘贴外部攻略链接时，服务端仅读取页面公开标题/描述等元信息并结合用户附注做结构化提炼，绝不编写越权爬虫。
- **实时气象与路线**：
  - 气象默认调用免 Key 的 **Open-Meteo** 公开接口按坐标与日期拉取降水概率、温度范围；检测到高降雨概率时，自动触发应急分支（`plan-b`）草案生成；
  - 路线支持可选高德 Web 服务地理编码/路径接口，未配置时使用本地结构化路线计算兜底。
- **熔断与诚实降级**：任意外部调用设置显式超时（模型 `15s`、检索/气象 `6s`）。未配置 Key、超时、配额耗尽或结构校验失败时，编排器自动切换确定性规则引擎生成完整可用方案，并如实将 `provenance.source` 置为 `rule-engine`。

---

## 五、类 Git 版本内核与单源预算机制

### 1. 不可变版本模型
- **提交（Commit）**：每次方案初始化、协商提案转正或 AI 局部重排，均通过 `commitPlanVersion` 生成一条不可变记录，包含 6 位确定性短哈希（`shortHash`）、父提交指针（`parentId`）、所属分支（`branchName`）、提交人、变更摘要、自动计算的字段级 Diff（`add` / `del` / `same`）以及完整 `PlanSnapshot`。
- **双分支隔离**：主干 `main` 承载常规方案，应急分支 `plan-b` 从指定主干节点分叉，两条分支拥有独立演进历史；用户可随时在两分支间切换，互不覆盖。
- **暂存区（Staging）**：`pending_proposals` 记录创建时的 `target_branch` 和 `base_commit_id`。服务端在事务内核对当前分支和版本，全员同意后才生成正式提交。旧数据库启动时补充两列，旧记录保留空值，不能据当前分支推断其原始基准。
- **非破坏性回滚**：回滚历史版本不删除任何后续提交，仅更新 `active_commit_id`；只要 `active_branch === 'main'` 且 `active_commit_id !== latest_main_commit_id`，界面即提供「撤销回滚 / 恢复最新」入口。

### 2. 预算单一事实源（Budget SSOT）
`packages/domain/src/itinerary/budget.ts` 提供唯一权威计算入口 `deriveBudgetSummary(snapshot)`：
- 遍历 `snapshot.budgetLines` 按类别（`food`、`ticket`、`transport`）聚合分项小计；
- 计算 `perPersonTotal = foodTotal + ticketTotal + transportTotal`、`remaining = snapshot.budgetCap - perPersonTotal`、`isOverBudget = remaining < 0` 以及四段可视化占比；
- 客户端首页摘要、行程头标、预算仪表盘与版本对比卡片统一消费该派生结果，在架构上根除跨页金额不一致的可能。

---

## 六、移动端设备能力集成与隐私可控设计

所有原生能力统一封装在 `apps/mobile/src/system/` 并提供跨端（iOS / Android / Web）安全降级：

| 能力模块 | 技术方案 | 权限与降级策略 |
| :--- | :--- | :--- |
| **本地提醒调度** | `expo-notifications` | 在隐私中心可随时开关；用户拒权或 Web 端自动降级为应用内顶部提醒条 |
| **系统日历协同** | `expo-calendar` | 读取空闲时段仅在本地或经授权后用于避撞校验；写入最终行程前强制弹出确认窗 |
| **混合路线与导航** | 离线 SVG 矢量拓扑图 + 可选高德 WebView + 系统深度链接 | 无在线地图 Key 时默认展示完整交互拓扑图；支持一键拉起高德/百度/系统原生地图导航 |
| **邀请分享** | `expo-clipboard` + 系统 `Share` API | 真实写入系统剪贴板并给出明确状态反馈，支持拉起系统原生分享面板 |
| **可扩展设备桥接** | `deviceBridge.ts` 抽象接口（NFC 近场碰一碰、穿戴运动健康参考、跨设备互联） | 保持纯接口抽象与诚实能力探测（未集成对应原生构建时明确返回不可用状态，不伪造回调），便于后续接入手机厂商原生 SDK |
| **隐私导出与擦除** | `/api/v1/privacy/export` 与级联删除接口 | 用户可随时导出自己参与的全部结构化 JSON 档案，或经二次确认后永久删除发起的活动及所有关联记录 |
