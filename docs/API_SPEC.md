# REST API 与 WebSocket 实时协同契约（v1.0）

> 本文档定义客户端与服务端之间的全部 HTTP 接口、实时推送事件、错误语义以及共享 TypeScript 数据模型。服务端以 Zod 强制校验所有入参，前后端严格共享 `packages/domain/src/types/` 中的类型定义。

---

## 一、通信约定与鉴权规范

### 1. 端点与协议
- **REST 前缀**：`/api/v1`（本地默认 `http://localhost:4000/api/v1`，真机局域网调试指向宿主机 IP）
- **WebSocket 端点**：`ws://<host>:<port>/ws?token=<jwt>&activityId=<activityId>&sinceSeq=<number>`
- **编码格式**：请求与响应统一 `application/json; charset=utf-8`，日期时间统一使用 ISO-8601 UTC 字符串。

### 2. 认证与权限控制
- 除 `GET /api/v1/health`、`POST /api/v1/auth/register`、`POST /api/v1/auth/login` 外，全部接口必须在 HTTP 头携带 `Authorization: Bearer <accessToken>`。
- 全部 `/activities/:activityId/*` 路由统一经过活动成员鉴权守卫：若当前用户不在该活动的 `activity_members` 中，一律返回 `403 ACTIVITY_FORBIDDEN`。

### 3. 标准响应信封

**成功返回**：
```json
{
  "ok": true,
  "data": {},
  "provenance": {
    "source": "deepseek",
    "updatedAt": "2026-12-09T15:00:00.000Z",
    "note": "由 DeepSeek 模型与 Open-Meteo 实时天气协同生成"
  }
}
```

**错误返回**：
```json
{
  "ok": false,
  "error": {
    "code": "INTAKE_EMPTY_ANSWER",
    "message": "请至少勾选一个选项，或在输入框填写补充说明后再提交",
    "field": "selectedOptions",
    "retryable": false
  }
}
```

### 4. 统一错误码表

| 错误码 | HTTP 状态 | 触发条件 |
| :--- | :---: | :--- |
| `VALIDATION_ERROR` | 400 | 请求体缺失必填字段或格式不符合 Schema |
| `INTAKE_EMPTY_ANSWER` | 400 | 追问单题既未选任何选项也未填自定义文本 |
| `TODO_EMPTY_TITLE` | 400 | 新建或编辑待办时标题为空白 |
| `VOTE_OPTION_INVALID` | 400 | 所投选项不存在或不属于目标互斥组 |
| `AUTH_INVALID_CREDENTIALS` | 401 | 账号不存在或密码校验失败 |
| `AUTH_TOKEN_INVALID` | 401 | 令牌缺失、篡改或已过期 |
| `ACTIVITY_FORBIDDEN` | 403 | 非活动成员尝试访问，或非发起人尝试删除活动 |
| `RESOURCE_NOT_FOUND` | 404 | 活动、邀请码、提交记录、提案或待办不存在 |
| `AUTH_ACCOUNT_CONFLICT` | 409 | 该手机号或邮箱已注册 |
| `FRIEND_REQUEST_CONFLICT` | 409 | 对方已是好友或存在待处理申请 |
| `PROPOSAL_UNCONFIRMED` | 409 | 提案未满足全员确认条件，或目标分支、基准版本与当前方案不匹配 |
| `PLAN_VALIDATION_FAILED` | 422 | 规划结果未通过时间/预算/地点硬约束校验 |

---

## 二、核心共享领域类型（`packages/domain/src/types/`）

```ts
export type ProvenanceSource =
  | 'deepseek'
  | 'qwen'
  | 'doubao'
  | 'tavily'
  | 'open-meteo'
  | 'amap'
  | 'rule-engine'
  | 'user';

export interface DataProvenance {
  source: ProvenanceSource;
  updatedAt: string;
  note?: string;
}

export type ActivityCategory = 'outing' | 'dining' | 'team_building' | 'short_trip' | 'study';

export interface ConstraintSet {
  category: ActivityCategory;
  city: string;
  dateLabel: string;
  memberCount: number;
  budgetCap: number;
  mustHave: string[];
  niceToHave: string[];
  dietaryNotes: string[];
  pacePreference: 'relaxed' | 'balanced' | 'packed';
  timeWindow: { earliestStart: string; latestEnd: string };
  customNotes: string[];
}

export interface BudgetLineItem {
  category: 'food' | 'ticket' | 'transport';
  label: string;
  amount: number;
  note?: string;
}

export interface BudgetSummary {
  budgetCap: number;
  foodTotal: number;
  ticketTotal: number;
  transportTotal: number;
  perPersonTotal: number;
  remaining: number;
  isOverBudget: boolean;
  ratios: {
    foodPct: number;
    ticketPct: number;
    transportPct: number;
    bufferPct: number;
  };
}

export interface TransitSegment {
  time: string;
  mode: 'subway' | 'bus' | 'walk' | 'bike' | 'taxi';
  title: string;
  directionHint: string;
  description: string;
  costPerPerson: number;
  badges: string[];
}

export interface ItineraryStop {
  id: string;
  startTime: string;
  tag: string;
  title: string;
  description: string;
  durationLabel: string;
  costPerPerson: number;
  highlightTag?: string;
  location: { name: string; address: string; lat: number; lng: number };
  transitBefore?: TransitSegment;
}

export interface PlanSnapshot {
  title: string;
  dateLabel: string;
  memberCount: number;
  budgetCap: number;
  totalDistanceKm: number;
  intensityLabel: string;
  weatherSummary: string;
  stops: ItineraryStop[];
  budgetLines: BudgetLineItem[];
  customNotes: string[];
}

export interface DiffLine {
  kind: 'add' | 'del' | 'same';
  text: string;
}

export interface PlanCommit {
  id: string;
  versionLabel: string;
  shortHash: string;
  parentId: string | null;
  branchName: 'main' | 'plan-b';
  authorId: string;
  authorName: string;
  createdAt: string;
  message: string;
  diffLines: DiffLine[];
  snapshot: PlanSnapshot;
  provenance: DataProvenance;
}

export interface OrchestratorTraceStep {
  agent: 'planner' | 'route' | 'budget' | 'preference' | 'weather' | 'validator';
  status: 'running' | 'done' | 'degraded' | 'repaired';
  summary: string;
  durationMs: number;
}

export interface ConflictItem {
  id: string;
  dimension: 'time' | 'activity' | 'food' | 'budget';
  title: string;
  severity: 'hard_conflict' | 'compatible_diff' | 'missing_info';
  memberPositions: Array<{ userId: string; displayName: string; answers: string[] }>;
  resolutionNote: string;
  voteGroupId?: string;
}

export interface VoteOption {
  id: string;
  label: string;
  description?: string;
  count: number;
  voterIds: string[];
  voterNames: string[];
  selectedByMe: boolean;
}

export interface VoteGroup {
  id: string;
  title: string;
  exclusive: true;
  totalVotes: number;
  options: VoteOption[];
}
```

---

## 三、REST API 端点清单

### 1. 系统健康与账号管理

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /health` | — | `{ status, llmMode, searchEnabled, serverTime }` | 探活并返回当前后端外部能力启用态（不泄露任何 Key） |
| `POST /auth/register` | `{ account, password, nickname }` | `{ token, user }` | 支持手机号或邮箱注册，自动初始化隐私配置 |
| `POST /auth/login` | `{ account, password }` | `{ token, user }` | 口令校验通过后签发 JWT |
| `GET /auth/me` | — | `{ user }` | 返回个人资料、隐私开关、账号隐私版本 `privacyRevision` 和各开关的最近写入版本 `privacyRevisions` |
| `PATCH /auth/me` | `{ nickname?, bio?, schedule?, preferences?, privacySettings?, privacyRevision? }` | `{ user }` | 更新资料或权限。客户端按开关版本合并隐私设置，隐私写入响应不回滚其他个人资料 |
| `POST /auth/me/recaps` | `{ activityTitle, dateLabel, rating, budgetPerPerson, takeaway, extractPreference? }` | `{ user }` | 记录活动复盘；勾选后自动将经验提炼至个人偏好库 |

**隐私开关的并发更新**

- 注册、登录和读取个人资料时，`user.privacyRevision` 返回账号隐私版本，`user.privacyRevisions[key]` 表示该开关最近一次写入时的账号版本。新账号初始值为 0，旧账号首次升级时沿用已有的账号隐私版本。
- 只要提交 `privacySettings` 就必须携带 `privacyRevision`，缺少版本返回 400。单个开关使用操作前观察到的该开关版本。批量更新使用读取所有目标开关时的同一快照版本。仅修改个人资料无需携带版本。
- 服务端在同一事务中校验每个目标开关。请求版本低于任一目标开关的最近写入版本，或高于账号版本时，整次请求返回 `409 VALIDATION_ERROR`，错误字段指向冲突开关，如 `privacySettings.enableLocalNotifications`。写入成功后账号版本递增，只有本次修改的开关获得新版本，重复提交相同值也生效。
- 冲突时重新读取当前值。开启请求不自动重发，若另一会话已关闭，则同步关闭状态并提示用户重新确认。仅当前会话最新的关闭请求可在仍处于开启状态时重试，最多 3 次。部署时先升级服务端，再升级客户端。
- 个人资料、复盘和隐私更新响应都可能乱序。客户端只接纳版本更高的开关值，账号版本取最大值。开启本地通知的写入成功后，客户端再次读取 `GET /auth/me` 核实当前授权。服务器对该读取返回 `Cache-Control: no-store`。
- 关闭本地通知的事务提交后，服务端向该账号在各个活动中的在线连接发送 `{"type":"notifications.disabled","revision":3}`，其中 `revision` 是通知开关的写入版本。连接建立时若通知已关闭，补发当前关闭版本。该帧不占用活动序号，其他成员不会收到。
- 客户端收到更新的关闭版本后清理该账号的系统提醒与应用内横幅。回到前台或刷新活动列表时重新核对设置。创建、恢复或延后待办时，系统授权弹窗结束后再核实账号设置。核实失败时保留待办操作结果，跳过本次系统提醒和横幅。设备离线期间无法即时撤回已交给系统的提醒。

**会话恢复**

服务端确认凭证无效时清除凭证。验证请求超时时保留本地凭证供重试，验证通过前不开放用户数据。验证成功后，好友或活动读取失败只提示刷新，不触发退出登录和账号级提醒清理。

### 2. 好友关系与活动邀请

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /friends` | — | `{ friends, incomingRequests, outgoingRequests }` | 获取当前好友与双边申请列表 |
| `GET /friends/search?q=` | Query `q` | `{ users }` | 按手机号、邮箱或昵称模糊检索真实注册用户 |
| `POST /friends/requests` | `{ targetUserId, greeting? }` | `{ request }` | 发起好友申请 |
| `POST /friends/requests/:id/respond` | `{ action: 'accept' \| 'decline' }` | `{ request, friendship? }` | 处理收到的好友申请 |
| `POST /activities/:id/invite-friend` | `{ friendUserId }` | `{ member }` | 将好友直接邀请进入活动群组并广播 `group.member.joined` |
| `POST /activities/join` | `{ inviteCode }` | `{ activity, member }` | 凭真实邀请码或解析后的邀请链接加入活动 |

### 3. 活动聚合管理

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities` | — | `{ activities }` | 返回用户参与的所有活动摘要（含派生人均预算与未办数） |
| `POST /activities` | `{ title, category, dateLabel, city, budgetCap, goalText? }` | `{ activity, initialCommit }` | 新建真实活动并生成初始版本骨架 |
| `GET /activities/:id/overview` | — | `{ activity, activeCommit, budgetSummary, members, weather, todoSummary, negotiationSummary, eventSeq }` | 首页与行程页统一聚合接口，消除跨页数据口径偏差 |
| `DELETE /activities/:id` | — | `{ deletedId }` | 发起人彻底删除活动及关联版本、聊天、投票和待办 |

**版本读取异常（#5，待联合评审）**
列表项与概览的 `budgetSummary` 可为 `null`，概览的 `activeCommit` 同时为 `null`。当前指针无法在本活动内定位版本、快照 JSON 损坏或结构校验失败时，两处均附带 `commitError: { activityId, commitId, reason }`。原因只含公开提示。其余活动和成员、协商、待办照常返回。客户端显示“预算暂不可用”，不得用活动上限或空明细重算。正常快照统一通过领域函数派生，合法零预算不带错误。无当前指针时沿用原初始化行为，列表采用初始预算，概览尝试读取最近版本，无记录时返回 404。

当创建或同意提案、分叉或切换将使用无法解析的快照时，返回 `409 VALIDATION_ERROR`，事务回滚且不广播。已有待决提案仍可查看和驳回。健康版本切换仍按原协议广播。

### 4. AI 对话与引导式需求采集

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/ai/session` | — | `{ messages, intakeState }` | 获取 AI 会话记录与当前多轮追问状态 |
| `POST /activities/:id/ai/intake/start` | `{ goalText, category? }` | `{ intakeState, currentQuestion }` | 按目标与活动场景启动多轮结构化追问（首句自动落为开场消息） |
| `POST /activities/:id/ai/intake/answer` | `{ questionKey, selectedOptions, customText? }` | `{ intakeState, nextQuestion?, completed }` | 单题提交并锁定回显；空答拦截返回 `400 INTAKE_EMPTY_ANSWER` |
| `POST /activities/:id/ai/intake/complete` | `{ commitToBranch?: 'main' \| 'plan-b' }` | `{ summaryMessage, replyMessage, snapshot, budgetSummary, trace, commit? }` | 汇总全部约束，调度多智能体管道生成经校验的方案并落库提交 |
| `POST /activities/:id/ai/chat` | `{ content }` | `{ userMessage, replyMessage, trace, proposedSnapshot? }` | 自由对话调整需求或触发局部重规划；自动识别文本中的攻略链接 |
| `POST /activities/:id/ai/parse-link` | `{ url, note? }` | `{ extractedSpot, replyMessage }` | 读取外部攻略链接公开元信息并结合附注提炼结构化候选地点 |

### 5. 群聊与多人协同问答

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/group` | — | `{ eventSeq, members, messages, groupIntake, conflicts }` | 拉取群成员、聊天消息、群内协同问答进度与已生成的冲突卡片 |
| `POST /activities/:id/group/messages` | `{ content }` | `{ message }` | 发送群消息并广播 `group.message.created` |
| `POST /activities/:id/group/intake/start` | `{ questions? }` | `{ eventSeq, groupIntake }` | 发起新一轮群问答，同一轮题目标识必须唯一。进行中加入的成员纳入本轮必答名单 |
| `POST /activities/:id/group/intake/answer` | `{ intakeId, questionKey, selectedOptions, customText? }` | `{ eventSeq, groupIntake, conflicts? }` | 全员完成后广播冲突分级。旧轮次或已结束的问答拒绝追加答案（409），保留原有投票 |

作答必须携带展示题目时的 `groupIntake.id` 作为 `intakeId`。旧客户端缺少此字段时返回 400，需更新客户端。选项不属于该题、单选题提交多个选项或禁用自填时提交补充内容均返回 400。轮次变更时应刷新题目并让用户重新作答，禁止自动替换轮次重发旧答案。校验失败不锁定答案，也不推进活动序号。

群时间题沿用请求格式和空答预检。事务内先检查问答状态、题目和重复锁定，再按当前题目的选项、单多选和自填权限校验。已勾选有效选项时，允许附上“10:00 集合”“06：30 到站”等普通备注，保留原文且不改变勾选范围。单个时刻不能单独作为可用时段。仅自填时须提供可识别的时段，如“上午”或“09:00-12:00”。

明确的限定附注（如“只限上午”）收窄所选时段，明确的忙碌区间（如“10:00-11:00 忙”）从中扣除。时刻越界、区间倒置或没有剩余可用时段时返回 `400 VALIDATION_ERROR`，不更新必答名单、不锁定、不推进序号、不广播，可在同轮修正重交。已结束或已锁定仍返回 409。

### 6. 冲突分级、互斥投票与应急切换

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/consensus` | — | `{ eventSeq, members, conflicts, voteGroups, pendingProposals, contingencyStatus }` | 拉取协商页全量视图 |
| `POST /activities/:id/consensus/vote` | `{ voteGroupId, optionId }` | `{ voteGroup, eventSeq }` | 单事务原子执行投票 / 改选回退 / 再次点击取消，广播 `consensus.vote.changed` |
| `POST /activities/:id/consensus/proposals` | `{ title, summary, snapshotPatch, baseCommitId? }` | `{ proposal, eventSeq }` | 记录当前方案的 `targetBranch` 与 `baseCommitId`。客户端传入的基准版本已过期时返回 409 |
| `POST /activities/:id/consensus/proposals/:pid/respond` | `{ decision: 'approve' \| 'reject' }` | `{ proposal, eventSeq, mergedCommit?, budgetSummary? }` | 成员对暂存项表态；全员同意自动在事务内生成新版本 Commit 并广播 |
| `POST /activities/:id/consensus/contingency` | `{ enable: boolean }` | `{ activeBranch, activeCommit, budgetSummary }` | 采纳或驳回雨备/应急分支，采纳即切换至 `plan-b` |

批准提案时服务端在事务内核对目标分支及基准版本。分支不符时需切回原分支。基准已变化或旧数据缺少基准信息时需重新发起提案。上述情形均返回 409，保留待决记录和已有表态，成员仍可驳回该提案。

### 7. 气象与类 Git 版本控制

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/weather` | — | `{ weather }` | 调用 Open-Meteo 拉取目标城市日期实时气象与降水告警 |
| `GET /activities/:id/versions` | — | `{ activeBranch, activeCommitId, latestMainCommitId, isRolledBack, commits, pendingProposals }` | 获取双分支完整 Commit 链、短哈希、Diff 与暂存区 |
| `POST /activities/:id/versions/commit` | `{ branchName, message, snapshot }` | `{ commit, budgetSummary }` | 提交新不可变版本并自动计算与父版本的 Diff |
| `POST /activities/:id/versions/rollback` | `{ targetCommitId }` | `{ activeCommit, budgetSummary, isRolledBack }` | 非破坏性回滚至任意历史节点并广播 `version.active.changed` |
| `POST /activities/:id/versions/restore` | — | `{ activeCommit, budgetSummary, isRolledBack: false }` | 撤销回滚，恢复至当前主干最新提交 |
| `POST /activities/:id/versions/switch-branch` | `{ branchName: 'main' \| 'plan-b' }` | `{ activeBranch, activeCommit, budgetSummary }` | 在 `main` 与 `plan-b` 间无损切换 |

### 8. 待办执行与隐私导出

| Method & Path | 入参 | 核心返回字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/todos` | — | `{ eventSeq, todos, summary: { pendingCount, soonCount, doneCount, nextReminder } }` | 在同一事务中读取活动序号、执行清单与顶部提醒摘要 |
| `POST /activities/:id/todos` | `{ title, detail?, dueLabel, dueAtIso?, remindOffset, assigneeName }` | `{ todo, summary }` | 新增待办（空标题拦截 `400 TODO_EMPTY_TITLE`）并广播 `todo.list.synced` |
| `PATCH /activities/:id/todos/:todoId` | `{ done?, snooze?, title?, dueLabel?, remindOffset?, assigneeName? }` | `{ todo, summary }` | 勾选完成/恢复、延后提醒或修改属性并同步全局计数 |
| `DELETE /activities/:id/todos/:todoId` | — | `{ deletedId, summary }` | 删除待办并广播最新计数 |
| `GET /privacy/export` | — | `{ exportedAt, user, friends, activities, commits, commitErrors?, todos }` | 在原有权限内导出可读版本。无法解析的各条历史记录单独列入 `commitErrors`，每条含 `activityId, commitId, reason`，无异常时省略该字段。 |

---

## 四、WebSocket 实时同步协议

- **连接保活**：服务端每 `25s` 发送心跳转发帧，客户端断线按指数退避重连（`1s → 2s → 4s → 最大 15s`）。
- **防乱序与断线补拉**：重连使用的 `sinceSeq` 只包含已连续同步的事件。出现缺口时补拉快照，按序重放晚于快照的事件，不重复计入未读数。补拉失败或快照过旧时按 1、2、4、8、15 秒退避重试，直至成功、断开或切换房间。
- **问答排序**：发起与作答响应的 `eventSeq` 对应 `group.intake.updated` 的序号。客户端按序合并问答状态，单项响应不推进房间游标。全员完成后，冲突和投票组使用下一条独立事件同步。
- **待办清单排序**：客户端按待办快照的 `eventSeq` 和 `todo.list.synced` 的 `seq` 合并清单与摘要。单独刷新待办不推进房间游标。全量补拉时，清单至少要覆盖活动概览的序号，才能提交该概览并继续重放事件。
- **成员名单排序**。活动概览、群聊和协商快照中的最新成员名单与入群事件独立记录序号。活动列表早于该序号时，从已同步的名单计算总人数和已确认人数。成员进度不推进整个房间的连续事件游标。
- **本地提醒核对**：登录恢复或刷新活动列表后，按当前账号核对系统提醒和应用内提醒。当前活动使用已同步的清单。其他活动若已移除或待办数为零，撤销对应提醒。仍有待办且本机存在提醒时，补读该活动的待办清单，仅保留未完成项。读取失败或序号落后时留待下次刷新核对。
- **协商响应排序**：协商全量视图的 `eventSeq` 表示快照覆盖的活动序号。投票、创建提案、表态响应中的 `eventSeq` 与对应投票或提案广播的 `seq` 一致。提案转正使用提案事件的序号，后续版本变更有独立序号。客户端按投票组或提案 ID 比较版本，单项 HTTP 响应不推进整个房间的同步序号。

### 广播消息格式
```json
{
  "eventId": "evt_01J9X...",
  "seq": 18,
  "type": "version.active.changed",
  "activityId": "act_01J9W...",
  "actorId": "usr_01J9V...",
  "timestamp": "2026-12-09T15:10:00.000Z",
  "payload": {}
}
```

| 事件类型 | 触发来源 | 客户端同步行为 |
| :--- | :--- | :--- |
| `activity.deleted` | 发起人删除活动，事务提交后广播空载荷，随后以 `4404` 关闭房间 | 停止重连，清理活动状态与本地提醒，刷新活动列表 |
| `group.message.created` | 群消息发送 | 追加消息气泡并更新群聊未读角标 |
| `group.member.joined` | 好友受邀 / 邀请码入群 | 按用户 ID 去重，同步概览、群聊、协商成员及活动列表的总人数和已确认人数，保留历史方案快照 |
| `group.intake.updated` | 发起问答、进行中有成员加入或提交单题 | 更新必答名单及作答进度 |
| `consensus.conflicts.updated` | 群问答完成或重新比对 | 刷新群聊与协商页冲突分级卡片 |
| `consensus.vote.changed` | 任意成员投票/改选/取消 | 原子替换对应 `VoteGroup` 状态与占比条 |
| `consensus.proposal.updated` | 创建、入群更新待决提案确认名单、表态或转正 | 刷新暂存区；若已转正联动更新版本链 |
| `version.active.changed` | 提交新版 / 回滚 / 撤销 / 切分支 | 全局刷新首页、行程、预算仪表盘与版本图 |
| `todo.list.synced` | 待办新增 / 完成 / 延后 / 删除 | 全局刷新顶栏铃铛红点、首页待办预览与清单页 |
