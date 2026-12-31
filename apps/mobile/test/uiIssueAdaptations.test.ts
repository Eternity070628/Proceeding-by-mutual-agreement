import assert from 'node:assert/strict';
import Module from 'node:module';
import { describe, it } from 'node:test';
import * as React from 'react';
import { createElement, type ReactElement, type ReactNode } from 'react';
import {
  createInitialPlanSnapshot,
  createPlanCommit,
  deriveBudgetSummary,
  type ActivityListItem,
  type ActivityOverview,
  type ConsensusOverview,
} from '@agree-then-go/domain';

Object.assign(globalThis, { React });

const { renderToStaticMarkup } = require('react-dom/server') as {
  renderToStaticMarkup(element: ReactElement): string;
};

function stubModule(name: string, exports: object): void {
  const path = require.resolve(name);
  const mod = new Module(path);
  mod.exports = exports;
  mod.loaded = true;
  require.cache[path] = mod;
}

interface MockProps {
  children?: ReactNode;
  label?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  visible?: boolean;
  testID?: string;
}

function host(tag: string) {
  return ({ children, accessibilityLabel, disabled, visible, testID }: MockProps) => {
    if (tag === 'modal' && visible === false) return null;
    return createElement(
      'div',
      {
        'data-tag': tag,
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'aria-disabled': disabled ? 'true' : undefined,
      },
      children,
    );
  };
}

stubModule('react-native', {
  Platform: { OS: 'web' },
  StyleSheet: {
    create: <T extends object>(styles: T): T => styles,
    absoluteFill: {},
    hairlineWidth: 1,
  },
  ActivityIndicator: host('activity-indicator'),
  Image: host('image'),
  ImageBackground: host('image-background'),
  KeyboardAvoidingView: host('keyboard-avoiding-view'),
  Modal: host('modal'),
  Pressable: host('pressable'),
  RefreshControl: host('refresh-control'),
  ScrollView: host('scroll-view'),
  Text: host('text'),
  TextInput: host('text-input'),
  View: host('view'),
});

stubModule('react-native-safe-area-context', {
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
});

stubModule('@expo/vector-icons/Ionicons', {
  __esModule: true,
  default: host('icon'),
});

stubModule('expo-blur', {
  BlurView: host('blur-view'),
});

stubModule('expo-router', {
  useRouter: () => ({ navigate: () => undefined }),
  useFocusEffect: () => undefined,
});

stubModule('expo-constants', {});
stubModule('expo-secure-store', { setItemAsync: async () => undefined, deleteItemAsync: async () => undefined });
stubModule('expo-notifications', {
  SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' },
  getPermissionsAsync: async () => ({ granted: false }),
  getAllScheduledNotificationsAsync: async () => [],
  cancelScheduledNotificationAsync: async () => undefined,
  scheduleNotificationAsync: async () => 'id',
});

// Stub asset require used by ActivityArtwork.tsx.
const artworkAssetPath = require.resolve('../src/design-system/assets/outdoor-atmosphere.jpg');
const artworkMod = new Module(artworkAssetPath);
artworkMod.exports = 1;
artworkMod.loaded = true;
require.cache[artworkAssetPath] = artworkMod;

interface MockGroupState {
  activityId: string | null;
  currentUserId: string | null;
  members: [];
  messages: [];
  groupIntake: {
    id: string;
    activityId: string;
    status: 'active' | 'completed';
    requiredMemberIds: string[];
    completedMemberIds: string[];
    createdAt: string;
    updatedAt: string;
    questions: Array<{
      question: {
        key: string;
        dimension: 'time';
        prompt: string;
        options: string[];
        multiSelect: boolean;
        allowCustomText: boolean;
      };
      pendingUserIds: string[];
      memberAnswers: [];
    }>;
  } | null;
  conflicts: [];
  unreadCount: number;
  sendingMessage: boolean;
  submittingQuestionKey: string | null;
  error: string | null;
  intakeError: string | null;
  markAsRead: () => void;
  refresh: () => Promise<void>;
  sendMessage: () => Promise<boolean>;
  startGroupIntake: () => Promise<boolean>;
  submitIntakeAnswer: () => Promise<boolean>;
}

let mockGroupState: MockGroupState;
let mockConsensusFeatureState: Record<string, unknown>;
let mockStoreState: {
  overview: ActivityOverview | null;
  activities: ActivityListItem[];
  activeActivityId: string | null;
  consensus: ConsensusOverview | null;
  lastError: string | null;
  user: { id: string; nickname: string } | null;
  unreadAgreeCount: number;
};

stubModule('../src/features/collab-todo', {
  useGroupChatFeature: () => mockGroupState,
  useConsensusFeature: () => mockConsensusFeatureState,
  useTodosFeature: () => ({
    bellBadgeCount: 0,
    previewTodos: [],
    todos: [],
    error: null,
  }),
});

stubModule('../src/features/auth-friends', {
  useInviteFeature: () => ({
    error: null,
    feedback: null,
    joining: false,
    copyInviteText: async () => undefined,
    joinByCodeOrLink: async () => null,
  }),
});

stubModule('../src/services', {
  apiClient: { createActivity: async () => ({ activity: { id: 'act-1' } }) },
  ApiClientError: class extends Error {},
  appStore: {
    refreshActivities: async () => undefined,
    refreshActiveActivity: async () => undefined,
    selectActivity: async () => undefined,
  },
  useAppStore: (selector?: (s: typeof mockStoreState) => unknown) =>
    selector ? selector(mockStoreState) : mockStoreState,
});

const {
  BUDGET_UNAVAILABLE_LABEL,
  BudgetGaugeCard,
  ProposalDecisionControls,
  formatActivityListBudget,
  readCommitErrorReason,
} = require('../src/design-system/PlanningCards') as typeof import('../src/design-system/PlanningCards');
const GroupScreen = (require('../app/(main)/group') as { default: () => ReactElement }).default;
const HomeScreen = (require('../app/(main)/index') as { default: () => ReactElement }).default;
const PlanScreen = (require('../app/(main)/plan') as { default: () => ReactElement }).default;
const AgreeScreen = (require('../app/(main)/agree') as { default: () => ReactElement }).default;

const CREATED_AT = '2026-12-26T10:00:00.000Z';

function buildOverview(id: string, foodCost: number): ActivityOverview {
  const base = createInitialPlanSnapshot({
    title: '测试活动-' + id,
    dateLabel: '周六',
    memberCount: 2,
    budgetCap: 200,
  });
  const snapshot = foodCost > 0
    ? { ...base, budgetLines: [{ category: 'food' as const, label: '简餐', amount: foodCost }] }
    : base;
  const activeCommit = createPlanCommit({
    id: 'cmt-' + id,
    versionLabel: 'v1',
    parentId: null,
    branchName: 'main',
    authorId: 'u1',
    authorName: '甲',
    createdAt: CREATED_AT,
    message: '初始化',
    previousSnapshot: null,
    snapshot,
    provenance: { source: 'user', updatedAt: CREATED_AT },
  });
  return {
    activity: {
      id,
      title: '测试活动-' + id,
      category: 'outing',
      dateLabel: '周六',
      city: '杭州',
      budgetCap: 200,
      inviteCode: 'ATG-1234',
      ownerId: 'u1',
      activeBranch: 'main',
      activeCommitId: activeCommit.id,
      latestMainCommitId: activeCommit.id,
      eventSeq: 1,
      createdAt: CREATED_AT,
    },
    activeCommit,
    budgetSummary: deriveBudgetSummary(snapshot),
    members: [],
    weather: null,
    todoSummary: { pendingCount: 0, soonCount: 0, doneCount: 0, nextReminder: null },
    negotiationSummary: {
      hardConflictCount: 0,
      compatibleDiffCount: 0,
      missingInfoCount: 0,
      openVoteGroupCount: 0,
      pendingProposalCount: 0,
    },
    eventSeq: 1,
  };
}

function buildCorruptedOverview(id: string, reason: string): ActivityOverview {
  const valid = buildOverview(id, 0);
  // Runtime shape delivered by lane D once Issue #5 isolation patch lands.
  return {
    ...valid,
    activeCommit: null as unknown as ActivityOverview['activeCommit'],
    budgetSummary: null as unknown as ActivityOverview['budgetSummary'],
    commitError: { activityId: id, commitId: 'cmt-bad', reason },
  } as ActivityOverview;
}

describe('Issue #4: group intake 400 error priority in Group screen', () => {
  function setupGroup(error: string | null, intakeError: string | null): void {
    mockGroupState = {
      activityId: 'act-1',
      currentUserId: 'u1',
      members: [],
      messages: [],
      groupIntake: {
        id: 'round-1',
        activityId: 'act-1',
        status: 'active',
        requiredMemberIds: ['u1'],
        completedMemberIds: [],
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        questions: [{
          question: {
            key: 'time',
            dimension: 'time',
            prompt: '你哪个时段方便？',
            options: ['上午', '下午'],
            multiSelect: true,
            allowCustomText: true,
          },
          pendingUserIds: ['u1'],
          memberAnswers: [],
        }],
      },
      conflicts: [],
      unreadCount: 0,
      sendingMessage: false,
      submittingQuestionKey: null,
      error,
      intakeError,
      markAsRead: () => undefined,
      refresh: async () => undefined,
      sendMessage: async () => true,
      startGroupIntake: async () => true,
      submitIntakeAnswer: async () => false,
    };
  }

  it('prioritizes the question 400 error inside the intake card when general error also exists', () => {
    setupGroup('发送消息失败，请稍后重试', '时间选项与补充说明冲突，请修改后重试');
    const html = renderToStaticMarkup(createElement(GroupScreen));
    assert.match(html, /时间选项与补充说明冲突，请修改后重试/);
    assert.doesNotMatch(html, /发送消息失败，请稍后重试/);
    const cardTitleIdx = html.indexOf('协同问答');
    const intakeErrIdx = html.indexOf('时间选项与补充说明冲突，请修改后重试');
    assert.ok(cardTitleIdx >= 0 && intakeErrIdx > cardTitleIdx);
  });

  it('still shows the general error banner when no intake error is active', () => {
    setupGroup('同步群聊数据失败，请重试', null);
    const html = renderToStaticMarkup(createElement(GroupScreen));
    assert.match(html, /同步群聊数据失败，请重试/);
  });
});

describe('Issue #5: commitError isolation UI across Home, Activity List, Plan, and Agree', () => {
  const defaultConsensusFeature = {
    activityId: 'act-bad',
    members: [],
    conflictVoteCards: [],
    pendingProposals: [],
    contingencyStatus: { hasPlanB: true, activeBranch: 'main' },
    submittingVoteGroupId: null,
    submittingProposalId: null,
    error: null,
    contingencyConfirmSheet: {
      visible: false,
      title: '',
      description: '',
      confirmLabel: '确认',
      onConfirm: () => undefined,
      onCancel: () => undefined,
    },
    markAsRead: () => undefined,
    refresh: async () => undefined,
    createProposal: async () => true,
    respondProposal: async () => true,
    requestContingencyToggle: () => undefined,
  };

  it('distinguishes 0 yuan, 48 yuan, and unavailable null budgets', () => {
    const zero = buildOverview('zero', 0).budgetSummary;
    const paid = buildOverview('paid', 48).budgetSummary;

    assert.equal(formatActivityListBudget(zero), '人均 ¥0');
    assert.equal(formatActivityListBudget(paid), '人均 ¥48');
    assert.equal(formatActivityListBudget(null), BUDGET_UNAVAILABLE_LABEL);
    assert.equal(readCommitErrorReason({ commitError: { reason: '快照 JSON 损坏' } }), '快照 JSON 损坏');
    assert.equal(readCommitErrorReason({}), null);

    const zeroHtml = renderToStaticMarkup(createElement(BudgetGaugeCard, {
      summary: zero,
      budgetLines: [],
      versionLabel: 'v1',
    }));
    assert.match(zeroHtml, /¥0/);
    assert.doesNotMatch(zeroHtml, /预算暂不可用/);

    const badHtml = renderToStaticMarkup(createElement(BudgetGaugeCard, {
      summary: null,
      budgetLines: [],
      versionLabel: '版本不可读',
      unavailableReason: '快照字段缺失',
    }));
    assert.match(badHtml, /预算暂不可用/);
    assert.match(badHtml, /快照字段缺失/);
  });

  it('renders Home, Plan, and Agree safely when activeCommit and budgetSummary are null', () => {
    const reason = '旧版本快照损坏';
    const corrupted = buildCorruptedOverview('bad', reason);
    const zeroOverview = buildOverview('zero', 0);
    const paidOverview = buildOverview('paid', 48);

    mockConsensusFeatureState = defaultConsensusFeature;
    mockStoreState = {
      overview: corrupted,
      activeActivityId: 'bad',
      activities: [
        {
          activity: zeroOverview.activity,
          memberCount: 2,
          confirmedCount: 1,
          budgetSummary: zeroOverview.budgetSummary,
          pendingTodoCount: 0,
          activeVersionLabel: 'v1',
          activeShortHash: 'abc123',
        },
        {
          activity: paidOverview.activity,
          memberCount: 2,
          confirmedCount: 1,
          budgetSummary: paidOverview.budgetSummary,
          pendingTodoCount: 0,
          activeVersionLabel: 'v1',
          activeShortHash: 'def456',
        },
        {
          activity: corrupted.activity,
          memberCount: 2,
          confirmedCount: 1,
          budgetSummary: null as unknown as ActivityListItem['budgetSummary'],
          pendingTodoCount: 0,
          activeVersionLabel: null,
          activeShortHash: null,
        },
      ],
      consensus: {
        eventSeq: 1,
        members: [],
        conflicts: [],
        voteGroups: [],
        pendingProposals: [],
        contingencyStatus: {
          hasPlanB: true,
          activeBranch: 'main',
          planBLatestCommitId: 'cmt-plan-b',
          rainAlert: false,
          weatherSummary: '晴',
        },
      },
      lastError: null,
      user: { id: 'u1', nickname: '甲' },
      unreadAgreeCount: 0,
    };

    const homeHtml = renderToStaticMarkup(createElement(HomeScreen));
    assert.match(homeHtml, /预算暂不可用/);
    assert.match(homeHtml, /旧版本快照损坏/);

    const planHtml = renderToStaticMarkup(createElement(PlanScreen));
    assert.match(planHtml, /当前方案版本不可读/);
    assert.match(planHtml, /预算暂不可用/);
    assert.match(planHtml, /旧版本快照损坏/);
    assert.match(planHtml, /切换方案/);
    assert.doesNotMatch(planHtml, /行程详情尚未载入/);

    const agreeHtml = renderToStaticMarkup(createElement(AgreeScreen));
    assert.match(agreeHtml, /暂不允许基于当前版本发起提案/);
    assert.match(agreeHtml, /aria-label="发起提案" aria-disabled="true"/);
  });

  it('disables approving an existing pending proposal while keeping reject enabled when activeCommit is null', () => {
    const reason = '旧版本快照损坏';
    const corrupted = buildCorruptedOverview('bad', reason);
    const pendingProposal = {
      id: 'prp-1',
      activityId: 'bad',
      title: '调整预算上限',
      summary: '将上限调整为 260 元',
      proposedPatch: { budgetCap: 260 },
      targetBranch: 'main' as const,
      baseCommitId: 'cmt-bad',
      createdBy: 'u2',
      requiredMemberIds: ['u1', 'u2'],
      approverIds: ['u2'],
      rejectedIds: [],
      status: 'pending' as const,
      mergedCommitId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    };

    mockConsensusFeatureState = {
      ...defaultConsensusFeature,
      activityId: 'bad',
      pendingProposals: [pendingProposal],
    };
    mockStoreState = {
      overview: corrupted,
      activeActivityId: 'bad',
      activities: [],
      consensus: {
        eventSeq: 2,
        members: [],
        conflicts: [],
        voteGroups: [],
        pendingProposals: [pendingProposal],
        contingencyStatus: {
          hasPlanB: true,
          activeBranch: 'main',
          planBLatestCommitId: 'cmt-plan-b',
          rainAlert: false,
          weatherSummary: '晴',
        },
      },
      lastError: null,
      user: { id: 'u1', nickname: '甲' },
      unreadAgreeCount: 0,
    };

    const agreeHtml = renderToStaticMarkup(createElement(AgreeScreen));
    assert.match(agreeHtml, /调整预算上限/);
    assert.match(agreeHtml, /查看提案/);
    assert.match(agreeHtml, /aria-label="发起提案" aria-disabled="true"/);

    const lockedHtml = renderToStaticMarkup(createElement(ProposalDecisionControls, {
      proposal: pendingProposal,
      currentUserId: 'u1',
      canApprove: false,
      unavailableReason: reason,
      error: null,
      submittingProposalId: null,
      onRespond: () => undefined,
    }));
    assert.match(lockedHtml, /暂不可同意此提案/);
    assert.match(lockedHtml, /旧版本快照损坏/);
    assert.match(lockedHtml, /aria-label="同意提案" aria-disabled="true"/);
    assert.match(lockedHtml, /aria-label="不同意"/);
    assert.doesNotMatch(lockedHtml, /aria-label="不同意" aria-disabled="true"/);

    const restoredHtml = renderToStaticMarkup(createElement(ProposalDecisionControls, {
      proposal: pendingProposal,
      currentUserId: 'u1',
      canApprove: true,
      unavailableReason: null,
      error: null,
      submittingProposalId: null,
      onRespond: () => undefined,
    }));
    assert.doesNotMatch(restoredHtml, /暂不可同意此提案/);
    assert.match(restoredHtml, /aria-label="同意提案"/);
    assert.doesNotMatch(restoredHtml, /aria-label="同意提案" aria-disabled="true"/);
  });

  it('keeps Home showing ¥0 for valid zero-budget activities and enables proposal creation', () => {
    const zero = buildOverview('zero', 0);
    mockConsensusFeatureState = { ...defaultConsensusFeature, activityId: 'zero' };
    mockStoreState = {
      overview: zero,
      activeActivityId: 'zero',
      activities: [],
      consensus: {
        eventSeq: 1,
        members: [],
        conflicts: [],
        voteGroups: [],
        pendingProposals: [],
        contingencyStatus: {
          hasPlanB: false,
          activeBranch: 'main',
          planBLatestCommitId: null,
          rainAlert: false,
          weatherSummary: '晴',
        },
      },
      lastError: null,
      user: { id: 'u1', nickname: '甲' },
      unreadAgreeCount: 0,
    };

    const homeHtml = renderToStaticMarkup(createElement(HomeScreen));
    assert.match(homeHtml, /¥0/);
    assert.doesNotMatch(homeHtml, /预算暂不可用/);

    const planHtml = renderToStaticMarkup(createElement(PlanScreen));
    assert.match(planHtml, /¥0/);
    assert.doesNotMatch(planHtml, /预算暂不可用/);

    const agreeHtml = renderToStaticMarkup(createElement(AgreeScreen));
    assert.doesNotMatch(agreeHtml, /暂不允许基于当前版本发起提案/);
    assert.doesNotMatch(agreeHtml, /aria-label="发起提案" aria-disabled="true"/);
  });
});
