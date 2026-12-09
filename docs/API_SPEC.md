# 《合意成行 · AGREE · THEN GO》API 与实时协同接口契约（v1.0）

> 本文档定义后端 REST API（`/api/v1/*`）、WebSocket 实时协议（`/ws`）、统一错误码及核心共享 TypeScript 数据结构。4 号负责后端底座与路由骨架，2/3/4 号按各自模块实现路由逻辑，1/2/3/4 号移动端统一按本契约联调。

---

## 一、通用协议约定

### 1. 基础配置
- **REST Base URL**：`http://<HOST>:4000/api/v1`（默认本机 `http://localhost:4000/api/v1`，真机联调填局域网 IP）
- **WebSocket URL**：`ws://<HOST>:4000/ws?token=<JWT>&activityId=<ACTIVITY_ID>`
- **鉴权头**：除 `/health`、`/auth/register`、`/auth/login`、`/auth/demo-login` 外，所有请求必带：
  `Authorization: Bearer <accessToken>`
- **Content-Type**：`application/json; charset=utf-8`

### 2. 统一响应信封

**成功响应**：
```json
{
  "ok": true,
  "data": {},
  "provenance": {
    "source": "deepseek",
    "updatedAt": "2026-12-09T14:30:00.000Z",
    "isSimulated": false,
    "note": "由 DeepSeek 模型与 Open-Meteo 实时天气联合生成"
  }
}
```

**失败响应**：
```json
{
  "ok": false,
  "error": {
    "code": "GRILL_EMPTY_ANSWER",
    "message": "先选至少一个选项，或者在下面自己写一句再提交",
    "field": "selectedOptions",
    "retryable": false
  }
}
```

### 3. 标准错误码表

| 错误码 | HTTP | 语义说明 |
| :--- | :---: | :--- |
| `AUTH_INVALID_CREDENTIALS` | 401 | 账号或密码错误 |
| `AUTH_TOKEN_EXPIRED` | 401 | 登录凭证无效或已过期 |
| `AUTH_ACCOUNT_EXISTS` | 409 | 手机号或邮箱已被注册 |
| `ACTIVITY_FORBIDDEN` | 403 | 当前用户不是该活动成员，无权读写 |
| `ACTIVITY_NOT_FOUND` | 404 | 活动不存在或邀请码无效 |
| `FRIEND_REQUEST_DUPLICATE` | 409 | 已是好友或存在未处理的好友申请 |
| `GRILL_EMPTY_ANSWER` | 400 | 追问未勾选任何选项且未填写自定义文本 |
| `VOTE_OPTION_INVALID` | 400 | 投票选项不属于当前互斥组 |
| `VERSION_COMMIT_NOT_FOUND` | 404 | 目标版本或分支不存在 |
| `PROPOSAL_NOT_FULLY_APPROVED` | 409 | 尚有成员未确认，不可转正为正式版本 |
| `TODO_EMPTY_TITLE` | 400 | 待办标题不能为空 |
| `NEXUS_VALIDATION_FAILED` | 422 | 方案未通过时间/预算/地点校验 |

---

## 二、核心共享 TypeScript 契约（`packages/domain/src/types/index.ts`）

```ts
export type ProvenanceSource =
  | 'deepseek'
  | 'qwen'
  | 'doubao'
  | 'tavily'
  | 'open-meteo'
  | 'amap'
  | 'rule-engine'
  | 'demo-simulated'
  | 'user';

export interface DataProvenance {
  source: ProvenanceSource;
  updatedAt: string;
  isSimulated: boolean;
  note?: string;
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

export interface ItineraryStop {
  id: string;
  startTime: string;
  tag: string;
  title: string;
  description: string;
  durationLabel: string;
  costPerPerson: number;
  highlightTag?: string;
  location: {
    name: string;
    address: string;
    lat: number;
    lng: number;
  };
  transitBefore?: {
    time: string;
    mode: 'subway' | 'bus' | 'walk' | 'bike' | 'taxi';
    title: string;
    directionTip: string;
    description: string;
    costPerPerson: number;
    badges: string[];
  };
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
  versionLabel: string; // e.g. "v1", "v2", "v3", "plan-b"
  shortHash: string;    // 6-char hex
  parentId: string | null;
  branchName: 'main' | 'plan-b';
  authorName: string;
  createdAt: string;
  message: string;
  diffLines: DiffLine[];
  snapshot: PlanSnapshot;
  provenance: DataProvenance;
}

export interface ConflictItem {
  id: string;
  field: 'time' | 'play' | 'food' | 'budget';
  title: string;
  kind: 'hard_conflict' | 'compatible_diff' | 'missing_info';
  memberSummary: string;
  aiSuggestion: string;
  voteGroupId?: string;
}

export interface VoteOption {
  id: string;
  label: string;
  description?: string;
  count: number;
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

## 三、REST API 全量端点清单

### 1. 认证与个人资料（4 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `POST /auth/register` | `{ account, password, nickname }`（`account` 自动识别手机号或邮箱） | `{ token, user }` | 注册新用户并自动初始化个人 DAYFLOW 与隐私默认配置 |
| `POST /auth/login` | `{ account, password }` | `{ token, user }` | 手机号或邮箱 + 密码登录 |
| `POST /auth/demo-login` | `{}` | `{ token, user, demoActivityId }` | 一键体验评委演示账号（自动确保「湖畔慢行日」演示局可用） |
| `GET /auth/me` | — | `{ user }` | 获取当前用户信息、DAYFLOW 日程、个人偏好、复盘记录与隐私开关 |
| `PATCH /auth/me` | `{ nickname?, bio?, dayflow?, preferences?, privacySettings? }` | `{ user }` | 更新个人资料、日程、偏好习惯或隐私授权开关 |
| `POST /auth/me/recaps` | `{ activityTitle, dateLabel, rating, budgetPerPerson, takeaway, autoAddPreference? }` | `{ user }` | 提交活动复盘，勾选后自动沉淀为个人偏好 |

### 2. 好友与邀请（4 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /friends` | — | `{ friends, incomingRequests, outgoingRequests }` | 获取真实好友列表与待处理好友申请 |
| `GET /friends/search?q=关键字` | `q`（手机号/邮箱/昵称） | `{ users }` | 搜索可添加的真实注册用户 |
| `POST /friends/requests` | `{ targetUserId, greeting? }` | `{ request }` | 发送好友申请 |
| `POST /friends/requests/:id/respond` | `{ action: 'accept' \| 'decline' }` | `{ request, friendship? }` | 同意或拒绝好友申请 |
| `POST /activities/:id/invite-friend` | `{ friendUserId }` | `{ member, inviteStatus }` | 直接点名邀请好友入群（WS 广播 `group.member.joined`） |
| `POST /activities/join` | `{ inviteCode }` | `{ activity, member }` | 通过真实邀请码/邀请链接加入活动群 |

### 3. 活动管理与演示局（4 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities` | — | `{ activities }` | 列出当前用户参与的全部活动（含当前版本、单源预算摘要与未办计数） |
| `POST /activities` | `{ title, dateLabel, city, budgetCap, template? }` | `{ activity }` | 创建全新真实活动并初始化 `v1` 骨架 |
| `GET /activities/:id/overview` | — | `{ activity, activeCommit, budgetSummary, members, weather, todoSummary, negotiationSummary }` | 首页/行程页统一拉取聚合视图（单源预算保证全站数字一致） |
| `POST /activities/demo-reset` | — | `{ activity }` | 一键重置「湖畔慢行日」演示局至初始验收态（`v1` ¥337、`v2` ¥286、`v3` ¥286、`plan-b`） |
| `DELETE /activities/:id` | — | `{ deletedId }` | 永久删除该活动及关联版本/聊天/待办记录（仅发起人） |

### 4. AI 对话与单人 Grill Me 追问（2 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/ai/messages` | — | `{ messages, grillState }` | 拉取 AI 对话历史与当前 4 题追问进度 |
| `POST /activities/:id/ai/chat` | `{ content }` | `{ userMessage, aiMessage, nexusTrace, suggestedSnapshot? }` | 自由对话或局部重规划指令；支持自动识别攻略链接 |
| `POST /activities/:id/ai/grill/start` | `{ goalText? }` | `{ grillState, currentQuestion }` | 开启 4 题个人追问（首页目标框进入时自动写入开场目标） |
| `POST /activities/:id/ai/grill/answer` | `{ questionKey, selectedOptions, customText? }` | `{ grillState, nextQuestion?, completed }` | 单题提交（空答返回 `GRILL_EMPTY_ANSWER`；通过后锁定并回显） |
| `POST /activities/:id/ai/grill/finish` | `{ applyAsNewVersion?: boolean }` | `{ summaryMessage, aiReplyMessage, generatedSnapshot, budgetSummary, nexusTrace, newCommit? }` | 汇总全部答案并由 NEXUS 现场生成定制方案（带来源标注） |
| `POST /activities/:id/ai/parse-link` | `{ url, userNote? }` | `{ parsedSpot, aiMessage }` | 解析用户粘贴的小红书/抖音/网页攻略链接为结构化候选地点 |

### 5. 群聊与多人协同问答（2 号 + 4 号协作）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/group` | — | `{ members, messages, groupGrill, conflicts }` | 拉取群成员、群聊消息、3 题群内问答状态与差异汇总卡 |
| `POST /activities/:id/group/messages` | `{ content, asMemberId? }` | `{ message }` | 发送群消息（演示局支持 `asMemberId` 切换模拟视角）；WS 广播 `group.message.created` |
| `POST /activities/:id/group/grill/start` | — | `{ groupGrill }` | AI 在群内发起 3 题协同问答（几点集合 / 吃的讲究 / 下午玩什么） |
| `POST /activities/:id/group/grill/answer` | `{ questionKey, selectedOptions, customText?, asMemberId? }` | `{ groupGrill, conflicts? }` | 提交本题作答（空答拦截、锁定回显）；全员答完自动生成差异卡并广播 `negotiation.conflict.generated` |
| `POST /activities/:id/group/grill/simulate-teammates` | `{ questionKey? }` | `{ groupGrill, conflicts? }` | 仅演示局可用：一键触发模拟队友完成当前题作答，便于单机 3 分钟答辩 |

### 6. 差异识别、互斥投票与协商确认（4 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/negotiation` | — | `{ members, conflicts, voteGroups, pendingProposals, planBStatus }` | 拉取协商页全量数据 |
| `POST /activities/:id/negotiation/vote` | `{ voteGroupId, optionId, asMemberId? }` | `{ voteGroup }` | **事务原子二选一投票**（改选自动回退原票数、再点取消）；WS 广播 `negotiation.vote.changed` |
| `POST /activities/:id/negotiation/proposals/:pid/confirm` | `{ decision: 'approve' \| 'reject', asMemberId? }` | `{ proposal, newCommit?, budgetSummary? }` | 对暂存折中项表态；全员同意自动创建新版本 Commit 并广播 `version.active.changed` |
| `POST /activities/:id/negotiation/plan-b` | `{ accept: boolean }` | `{ activeBranch, activeCommit, budgetSummary }` | 一键采纳或驳回雨备方案；采纳即切换至 `plan-b` 分支并全站广播 |

### 7. 行程、天气与类 Git 版本控制（3 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/weather` | — | `{ weather }` | 调用 Open-Meteo 获取目标日期实时天气（含降雨预警与 `provenance`） |
| `GET /activities/:id/versions` | — | `{ activeBranch, activeCommitId, latestMainCommitId, isRolledBack, commits, pendingProposals }` | 获取完整双分支 Commit 链、短哈希、增删 Diff 与暂存区 |
| `POST /activities/:id/versions/commit` | `{ branchName, message, snapshot }` | `{ commit, budgetSummary }` | 手动或程序化提交新版本快照 |
| `POST /activities/:id/versions/rollback` | `{ targetCommitId }` | `{ activeCommit, budgetSummary, isRolledBack }` | **非破坏性回滚**至任意历史版本（不删新版）；WS 广播 `version.active.changed` |
| `POST /activities/:id/versions/restore` | — | `{ activeCommit, budgetSummary, isRolledBack: false }` | 撤销回滚，一键恢复到 `latestMainCommitId` |
| `POST /activities/:id/versions/switch-branch` | `{ branchName: 'main' \| 'plan-b' }` | `{ activeBranch, activeCommit, budgetSummary }` | 在主方案与雨备分支间无损切换 |

### 8. 待办提醒与隐私导出（4 号负责）

| Method & Path | 请求体 / 参数 | 返回 `data` 核心字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET /activities/:id/todos` | — | `{ todos, summary: { pendingCount, soonCount, doneCount, nextReminder } }` | 拉取待办列表、顶部统计与下一条置顶提醒 |
| `POST /activities/:id/todos` | `{ title, detail?, dueLabel, remindOffset, assignee }` | `{ todo, summary }` | 新增待办（空标题返回 `TODO_EMPTY_TITLE`）；WS 广播 `todo.list.synced` |
| `PATCH /activities/:id/todos/:todoId` | `{ done?, snooze?, title?, dueLabel?, remindOffset?, assignee? }` | `{ todo, summary }` | 完成/恢复、延后提醒或编辑待办；WS 实时同步全站计数与铃铛红点 |
| `DELETE /activities/:id/todos/:todoId` | — | `{ deletedId, summary }` | 删除待办并同步全站计数 |
| `GET /privacy/export` | — | `{ exportedAt, user, friends, activities, commits, todos }` | 导出当前用户的完整可审计 JSON 记录 |

---

## 四、WebSocket 实时事件协议

连接成功后，服务端将把同一 `activityId` 房间内的任意变更实时广播给全部在线成员：

```json
{
  "eventId": "evt_20261209_001",
  "type": "todo.list.synced",
  "activityId": "act_lakeside_demo",
  "actorId": "usr_01",
  "timestamp": "2026-12-09T14:40:00.000Z",
  "payload": {
    "pendingCount": 3,
    "soonCount": 1,
    "doneCount": 2
  }
}
```

| 事件名 `type` | 触发动作 | 客户端 Store 响应动作 |
| :--- | :--- | :--- |
| `group.message.created` | 发送群消息 / AI 群播报 | 追加群消息气泡，更新群聊未读角标 |
| `group.member.joined` | 好友受邀入群 / 邀请码加入 | 刷新成员头像条与协商页成员列表 |
| `group.grill.updated` | 成员提交群问答单题 | 更新群内问答卡片的成员已填标签 |
| `negotiation.conflict.generated` | 群问答全员答完 | 在群聊与协商页同步渲染差异卡与投票组 |
| `negotiation.vote.changed` | 任意成员点击二选一投票 | 原子替换对应 `VoteGroup` 票数与进度条 |
| `negotiation.proposal.confirmed` | 折中项成员表态或转正 | 更新暂存区状态；若转正同步触发版本刷新 |
| `version.active.changed` | 提交新版 / 回滚 / 撤销 / 切分支 | **全站同步刷新**首页、行程页、预算明细与版本树 |
| `todo.list.synced` | 待办增/改/完成/延后/删 | **全站同步刷新**铃铛红点、首页待办预览、行程清单与待办页 |
