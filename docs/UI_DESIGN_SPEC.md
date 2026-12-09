# UI 设计系统与交互规范（Modern Travel Editorial）

> 本文档定义 **合意成行（AgreeThenGo）** 移动端全套视觉与交互标准。本规范由 UI 泳道负责人独占维护于 `apps/mobile/src/design-system/`，其他业务泳道通过消费语义 Token 与标准组件 Props 进行数据绑定。

---

## 一、设计理念：清爽现代旅志风（Modern Travel Editorial）

群体出行规划本质上是一件轻快、有期待感、同时又需要精准数字和清晰共识的事情。视觉风格定位为**「清爽现代旅志风」**：
- **轻透呼吸感**：以柔和冷云白为画布，配合纯白微浮层卡片与轻弥散冷阴影，避免沉闷压迫的表单感；
- **语义高辨识**：用清透的晴空电光蓝引导主路径，用高对比珊瑚橙一眼标出「真冲突 / 超预算 / 紧急提醒」，用青翡绿传递「已合意 / 伪冲突兼容 / 预算充裕」，用琥珀金承载「应急备选分支 / 待全员确认的暂存变更」；
- **信息分层明确**：行程路线、金额明细、版本短哈希等关键决策数字全部采用等宽数字排版（`tabular-nums`）与图形化呈现（矢量路线拓扑图、堆叠预算条、SVG 分支轨道图），一眼扫完不靠长段文字堆砌；
- **拇指友好单手操作**：核心导航收口于底部悬浮胶囊栏，高频 AI 入口以右下角渐变悬浮球承接，所有可点击热区不小于 `44×44pt`。

---

## 二、Design Tokens（`design-system/theme.ts`）

### 1. 色彩系统（Light-First，正文对比度满足 WCAG AA）

| Token | 色值 | 语义用途 |
| :--- | :--- | :--- |
| `colors.canvas` | `#F4F7FB` | 页面底布（云雾冷白） |
| `colors.surface` | `#FFFFFF` | 一级卡片、底部悬浮栏、确认抽屉 |
| `colors.surfaceSubtle` | `#EEF3FA` | 输入框填充、未选中胶囊、进度条轨道槽 |
| `colors.border` | `#E3ECF7` | 1px 柔和分割线与卡片细描边 |
| `colors.inkPrimary` | `#0F172A` | 主标题、重点金额与主体文字 |
| `colors.inkSecondary` | `#475569` | 说明文字、地点描述与副标题 |
| `colors.inkMuted` | `#94A3B8` | 时间戳、占位提示、次要辅助信息 |
| `colors.brand` | `#2563EB` | 主按钮、主干 `main` 节点、激活导航、路线高亮 |
| `colors.brandSky` | `#0EA5E9` | 品牌渐变辅色、AI 悬浮球光泽、气象信息强调 |
| `colors.brandSoft` | `#EFF6FF` | 选中态浅底、品牌徽章背景 |
| `colors.coral` | `#FF6B4A` | 真冲突警示、预算超支态、未办红点角标 |
| `colors.coralSoft` | `#FFF1ED` | 冲突卡强调底、超支警示横幅底 |
| `colors.jade` | `#10B981` | 已合意状态、伪冲突兼容标签、预算余量、已完成勾选 |
| `colors.jadeSoft` | `#ECFDF5` | 兼容提示底、已确认徽章底 |
| `colors.amber` | `#F59E0B` | `plan-b` 应急分支、暂存区挂起项、临近提醒 |
| `colors.amberSoft` | `#FFFBEB` | 应急预案卡底、待确认提示底 |
| `colors.palette[0..5]` | `#3B82F6` `#F97316` `#14B8A6` `#8B5CF6` `#EC4899` `#06B6D4` | 多人群成员头像与并行子代理状态色 |

### 2. 排版、间距、圆角与阴影

| 样式等级 | 字号 / 行高 | 字重 | 规则 |
| :--- | :--- | :---: | :--- |
| `display` | `26 / 34` | `700` | 金额总览、认证页主标题（启用 `tabular-nums`） |
| `h1` | `22 / 30` | `700` | 页面顶栏主标题 |
| `h2` | `17 / 24` | `700` | 卡片主标题与分区标题 |
| `h3` | `15 / 22` | `600` | 站点名、冲突项标题、待办名称 |
| `body` | `14 / 21` | `400` | 正文、聊天气泡、详情说明 |
| `caption` | `12 / 18` | `500` | 胶囊标签、时间戳、数据源徽章 |
| `mono` | `12 / 16` | `600` | 版本短哈希、版本号、邀请码（等宽字体） |

- **间距网格**：以 `4pt` 为基准（`4 / 8 / 12 / 16 / 20 / 24 / 32`），页面左右标准边距 `16pt`，卡片内边距 `16–20pt`。
- **圆角系统**：小标签 `8`、按钮与输入框 `14`、常规卡片 `20`、主摘要头卡 `24`、悬浮胶囊底栏 `28`、头像与筛选胶囊 `999`。
- **卡片阴影**：`shadowColor: '#0F172A'`, `shadowOpacity: 0.06`, `shadowRadius: 16`, `shadowOffset: { width: 0, height: 6 }`, `elevation: 3`。
- **动效基线**：状态切换与胶囊按压 `150ms ease-out`；面板与抽屉滑入 `240ms cubic-bezier(0.22, 1, 0.36, 1)`；遵循系统减少动态效果偏好。

---

## 三、全局导航与壳层结构

```mermaid
flowchart TB
  ROOT["Root Layout (JWT 会话守卫)"]
  ROOT -->|"未认证"| AUTH["(auth) 登录 / 注册"]
  ROOT -->|"已认证"| MAIN["(tabs) 顶栏 + 悬浮胶囊底栏 + 渐变AI悬浮球"]

  MAIN --> T_HOME["首页 · 活动总览"]
  MAIN --> T_PLAN["行程 · 路线与预算"]
  MAIN --> T_GROUP["群聊 · 协同问答"]
  MAIN --> T_AGREE["协商 · 冲突与投票"]
  MAIN --> T_MINE["我的 · 日程与复盘"]

  MAIN -.->|"悬浮AI球 / 首页发起卡"| M_AI["modal/ai-chat · AI规划工作室"]
  MAIN -.->|"版本条入口"| M_VER["modal/history · 类Git版本历史"]
  MAIN -.->|"铃铛红点 / 首页 / 行程 / 我的"| M_TODO["modal/remind · 待办提醒中心"]
  MAIN -.->|"邀请入口"| M_INV["modal/invite · 邀请与分享"]
  M_INV -.-> M_FRD["modal/friends · 好友管理"]
  T_MINE -.-> M_FRD
  T_MINE -.-> M_PRIV["modal/privacy · 隐私与数据控制"]
```

### 壳层交互规则
- **顶部栏（`TopAppBar`）**：左侧为「活动切换器胶囊」（切换已有活动、发起新局、输入邀请码加入）；右侧为「带实时未办计数红点的铃铛按钮」与用户头像。
- **底部悬浮胶囊栏（`FloatingTabBar`）**：固定悬浮于 5 大主 Tab 页面底部，高度 `64pt` + 安全区偏移；群聊与协商 Tab 支持未读数字角标；进入 `modal/*` 页面时隐藏。
- **右下角渐变 AI 球（`FloatingAiOrb`）**：尺寸 `56×56pt`，蓝青渐变微光阴影，悬浮于首页、行程、协商、我的页面右下角；在群聊页与 `modal/*` 页自动隐去避免遮挡输入栏。

---

## 四、全部 12 页布局与交互状态规范

### 1. 登录与注册页（`(auth)/login` & `(auth)/register`）
- 顶部品牌渐进色视觉区 + 简洁说明副标题。
- 账号输入框自动兼容手机号与邮箱，密码框支持显隐切换，提交前做即时格式与空值校验，错误提示直接贴合字段下方。
- 新用户登录进入首页若尚无参与活动，呈现友好空态卡，提供「发起我的第一场群体活动」与「输入邀请码加入好友活动」两个并列入口。

### 2. 首页 · 活动总览（`(tabs)/index`）
- **一句话攒局发起卡**：可编辑目标输入框 + 场景快选胶囊（周末出游 / 朋友聚餐 / 短途旅行 / 团建 / 小组自习）+ 主操作按钮直入 AI 规划工作室。
- **当前活动杂志风摘要卡**：蓝青渐变头部区呈现活动名、日期与当前版本徽章（分支 + 短哈希）；主体区展示成员头像堆叠、全员确认进度环、单源人均预算与上限对比，以及 4 个快捷操作按钮（查看行程 / 进群聊 / 邀请好友 / 版本历史）。
- **四维状态速览（2×2 网格）**：路线距离与交通概览、预算状态、成员确认进度、目标日实时天气（附 `ProvenanceBadge`）。
- **待办紧凑预览条 & 天气应急提醒条**：实时展示最近 3 条未办待办；若气象存在降水或极端风险，展示一键切换/查看 `plan-b` 应急方案横幅。

### 3. AI 规划与引导式追问工作室（`modal/ai-chat`）
- 顶部常驻折叠式 **多智能体执行轨迹条**：运行期间依次点亮 `Planner → 路线 / 预算 / 偏好 / 气象 → 约束校验`，清晰反馈当前处于真实模型还是本地规则兜底。
- **结构化追问卡（`GrillQuestionCard`）**：顶部步进条（如 `1 / N`）+ 多选胶囊云 + 独立「选项不合适？自己补充一句」输入框；空答提交时在卡片内高亮珊瑚橙校验提示；提交后立即锁定控件并折叠展示已选摘要。
- 全部追问完成后自动插入用户汇总复述气泡，随即输出带 `ProvenanceBadge` 的结构化方案预览卡，附「设为当前版本」「查看行程」「发起群内协商」按钮。
- 底部输入框支持自由文字局部修改指令，也支持粘贴公开攻略链接自动识别解析为候选地点卡。

### 4. 行程与混合路线页（`(tabs)/plan`）
- **当前版本条**：展示当前生效分支、版本号与短哈希；处于回滚态或应急分支时自动高亮提示，并提供「版本历史」与「快速回滚/恢复」按钮。
- **混合路线卡片（`RouteTopologyMap`）**：提供「矢量路线图（默认离线可用）」与「在线地图（配置高德 Key 启用）」分段切换；矢量模式下用平滑 SVG 折线串联编号站点、交通方式图标与总移动距离，点击任一站点展开地址卡并可一键拉起高德/百度/系统原生地图导航。
- **时间轴卡片流**：站点卡片与浅蓝色交通接驳卡片交替排列，交通卡突出显示线路编号、换乘方向提示与预计时长费用。
- **单源预算仪表盘（`BudgetGaugeCard`）**：醒目展示实时派生的人均总价与预算上限差额；4 色分段进度条直观呈现餐饮、门票、交通与余量比例，超支时进度条与标签自动切换珊瑚橙警示态。
- **应急预案卡 & 同步执行清单**：支持一键切入 `plan-b`、经 `ConfirmSheet` 授权将已确认行程写入手机系统日历、以及直达待办提醒中心。

### 5. 类 Git 版本历史页（`modal/history`）
- 顶部**状态恢复横幅**：处于历史回滚态或 `plan-b` 时置顶展示一键「恢复到主干最新版 / 撤销回滚」。
- 顶部 `main 主方案` / `plan-b 应急分支` 分段切换器。
- **暂存区 · 待确认提案卡**（琥珀描边）：明确标明未全员点头不写入正式历史。
- **SVG 双轨分支与 Commit 卡片链（`GitCommitGraph`）**：左侧渲染垂直轨道、分支节点与当前 HEAD 光环，右侧依次呈现版本号、等宽短哈希、提交作者与时间、红绿结构化 Diff 行（`+` 青翡绿 / `−` 珊瑚橙）及「回滚到此版本」按钮（触发 `ConfirmSheet` 二次确认）。

### 6. 群聊与多人协同问答页（`(tabs)/group`）
- 顶部在线成员头像条 + 「邀请好友」按钮。
- 实时聊天气泡流（WebSocket 驱动，支持文本沟通与 AI 关键节点播报）。
- **嵌入式多人协同问答卡**：按题目展示各成员已填状态与标签云 + 当前用户的多选与自填输入区；提交后锁定本人答案并实时广播给全群。
- 全员答完自动在流中生成 **冲突分级汇总卡**，点击可一键跳转协商页定案。

### 7. 协商与原子投票页（`(tabs)/agree`）
- **成员约束档案横滑栏**：展示每位成员的可用时段、预算上限、关键偏好与确认态。
- **真冲突 · 二选一互斥投票卡（`ConflictVoteCard`）**：珊瑚橙标题标签 + 各选项动态占比进度条 + 实时票数与投票成员名；点击已选项取消，改选另一项原子回退原票数。
- **伪冲突 · 兼容摘要卡**：青翡绿徽章说明各方需求已可同时兼顾，减少无效争论。
- **折中提案待确认区**：展示当前同意/待表态成员名单；本人可点击同意或提出异议，全员同意自动创建新版本 Commit。
- **应急分支采纳卡**：气象预警或成员触发变更时，提供采纳或暂缓按钮。

### 8. 待办提醒中心（`modal/remind`）
- 顶部「下一条即将提醒」置顶横幅 + 三格实时统计卡（未完成 / 临近截止 / 已完成）。
- 可折叠快速新建表单（标题、截止时间、提前提醒量、指派负责人；空标题即时拦截）。
- 待办条目支持左侧圆圈勾选完成/恢复、「办好了」、「延后提醒」、「删除」，所有操作即时经全局 Store 同步至顶栏铃铛计数、首页预览与行程清单。

### 9–12. 邀请、好友管理、个人日常与隐私中心
- **邀请页（`modal/invite`）**：展示活动邀请码与规范邀请文案，支持一键复制剪贴板（带即时反馈）与拉起系统分享；下方展示真实好友列表支持直接点名邀请入群；底部展示扩展设备能力入口（如近场碰一碰入群，未接入对应原生构建时诚实提示不可用状态）。
- **好友管理页（`modal/friends`）**：关键词搜索用户、发送好友申请、处理待审批申请、管理已建立好友关系。
- **我的页（`(tabs)/mine`）**：账号资料卡、待办与好友入口、个人日程列表（支持授权读取手机系统日历以检测活动冲突）、可编辑的个人习惯偏好列表、以及历史活动复盘列表（支持新增复盘并提炼个人偏好）。
- **隐私与数据控制中心（`modal/privacy`）**：独立开关控制个人日程共享、AI 偏好学习、本地推送提醒、系统日历读写；展示设备能力桥接状态；提供「导出全部记录（JSON）」「删除活动数据（二次确认）」与「退出登录」。

---

## 五、设计系统核心组件 Props 契约

业务泳道统一通过以下只读 Props 契约绑定状态，不得越界重写内部样式：

```ts
export interface ProvenanceBadgeProps {
  provenance: DataProvenance;
  compact?: boolean;
}

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'brand' | 'coral' | 'amber';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export interface BudgetGaugeCardProps {
  summary: BudgetSummary;
  budgetLines: BudgetLineItem[];
  versionLabel: string;
}

export interface RouteTopologyMapProps {
  stops: ItineraryStop[];
  totalDistanceKm: number;
  amapJsKey?: string;
  onNavigateExternal: (stop: ItineraryStop, provider: 'amap' | 'baidu' | 'system') => void;
}

export interface GitCommitGraphProps {
  activeBranch: 'main' | 'plan-b';
  activeCommitId: string;
  latestMainCommitId: string;
  commits: PlanCommit[];
  onRequestRollback: (commit: PlanCommit) => void;
  onRestoreLatest: () => void;
  onSwitchBranch: (branch: 'main' | 'plan-b') => void;
}

export interface ConflictVoteCardProps {
  conflict: ConflictItem;
  voteGroup?: VoteGroup;
  submitting?: boolean;
  onVote: (voteGroupId: string, optionId: string) => void;
}
```
