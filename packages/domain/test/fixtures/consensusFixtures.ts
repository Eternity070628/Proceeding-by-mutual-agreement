import type {
  GroupDimensionAnswer,
  GroupParticipant,
  PendingProposal,
  PlanSnapshot,
  VoteGroupDefinition,
} from '../../src';

export const FIXTURE_MEMBERS: GroupParticipant[] = [
  { userId: 'u_alpha', displayName: '成员甲' },
  { userId: 'u_beta', displayName: '成员乙' },
  { userId: 'u_gamma', displayName: '成员丙' },
];

export const FIXTURE_CONFLICT_ANSWERS: GroupDimensionAnswer[] = [
  // time: disjoint morning vs afternoon -> hard_conflict
  {
    userId: 'u_alpha',
    displayName: '成员甲',
    dimension: 'time',
    selectedOptions: ['上午出发（09:00-12:00）'],
    customText: '',
  },
  {
    userId: 'u_beta',
    displayName: '成员乙',
    dimension: 'time',
    selectedOptions: ['午后出发（13:30-18:00）'],
    customText: '',
  },
  {
    userId: 'u_gamma',
    displayName: '成员丙',
    dimension: 'time',
    selectedOptions: ['傍晚夜场（18:00-22:00）'],
    customText: '',
  },
  // activity: opposing poles -> hard_conflict
  {
    userId: 'u_alpha',
    displayName: '成员甲',
    dimension: 'activity',
    selectedOptions: ['轻松散步拍照'],
    customText: '',
  },
  {
    userId: 'u_beta',
    displayName: '成员乙',
    dimension: 'activity',
    selectedOptions: ['户外徒步高强度'],
    customText: '',
  },
  {
    userId: 'u_gamma',
    displayName: '成员丙',
    dimension: 'activity',
    selectedOptions: ['室内展馆手作'],
    customText: '',
  },
  // food: dietary notes & dessert -> compatible_diff
  {
    userId: 'u_alpha',
    displayName: '成员甲',
    dimension: 'food',
    selectedOptions: ['清淡不吃辣'],
    customText: '不吃香菜',
  },
  {
    userId: 'u_beta',
    displayName: '成员乙',
    dimension: 'food',
    selectedOptions: ['爱甜品饮品'],
    customText: '',
  },
  {
    userId: 'u_gamma',
    displayName: '成员丙',
    dimension: 'food',
    selectedOptions: ['微辣皆可'],
    customText: '少油更好',
  },
  // budget: disjoint -> hard_conflict
  {
    userId: 'u_alpha',
    displayName: '成员甲',
    dimension: 'budget',
    selectedOptions: ['100元以内'],
    customText: '',
  },
  {
    userId: 'u_beta',
    displayName: '成员乙',
    dimension: 'budget',
    selectedOptions: ['350元以上'],
    customText: '',
  },
  {
    userId: 'u_gamma',
    displayName: '成员丙',
    dimension: 'budget',
    selectedOptions: ['100元以内'],
    customText: '',
  },
];

export const FIXTURE_VOTE_DEF: VoteGroupDefinition = {
  id: 'vg_time_1',
  title: '二选一：确定集合时段',
  options: [
    { id: 'opt_morning', label: '上午 09:30 出发' },
    { id: 'opt_afternoon', label: '午后 14:00 出发' },
  ],
};

export const FIXTURE_PROPOSAL: PendingProposal = {
  id: 'prp_1',
  activityId: 'act_1',
  title: '调整午餐预算并增加下午茶站点',
  summary: '把午餐预算微调为 65 元，并加入室内咖啡馆休息',
  proposedPatch: {
    budgetCap: 200,
    budgetLines: [
      { category: 'food', label: '午餐与下午茶', amount: 95 },
      { category: 'ticket', label: '展馆门票', amount: 40 },
      { category: 'transport', label: '地铁往返', amount: 12 },
    ],
  },
  approverIds: [],
  rejectedIds: [],
  requiredMemberIds: ['u_alpha', 'u_beta', 'u_gamma'],
  status: 'pending',
  mergedCommitId: null,
  createdBy: 'u_alpha',
  createdAt: '2026-12-10T01:00:00.000Z',
  updatedAt: '2026-12-10T01:00:00.000Z',
};

export const BUDGET_FIXTURE_SNAPSHOTS: Record<string, PlanSnapshot> = {
  abundant: {
    title: '充裕预算样本',
    dateLabel: '周六',
    memberCount: 4,
    budgetCap: 200,
    totalDistanceKm: 6.5,
    intensityLabel: '轻松',
    weatherSummary: '多云',
    stops: [],
    budgetLines: [
      { category: 'food', label: '午餐', amount: 68 },
      { category: 'food', label: '饮品', amount: 22 },
      { category: 'ticket', label: '展馆票', amount: 30 },
      { category: 'transport', label: '地铁', amount: 10 },
    ],
    customNotes: [],
  },
  exact: {
    title: '刚好持平样本',
    dateLabel: '周日',
    memberCount: 3,
    budgetCap: 150,
    totalDistanceKm: 4.2,
    intensityLabel: '适中',
    weatherSummary: '晴',
    stops: [],
    budgetLines: [
      { category: 'food', label: '正餐', amount: 100 },
      { category: 'ticket', label: '门票', amount: 35 },
      { category: 'transport', label: '公交', amount: 15 },
    ],
    customNotes: [],
  },
  overBudget: {
    title: '超预算样本',
    dateLabel: '周六',
    memberCount: 5,
    budgetCap: 120,
    totalDistanceKm: 11.0,
    intensityLabel: '紧凑',
    weatherSummary: '晴',
    stops: [],
    budgetLines: [
      { category: 'food', label: '正餐', amount: 95 },
      { category: 'ticket', label: '景区联票', amount: 65 },
      { category: 'transport', label: '打车拼车', amount: 25 },
    ],
    customNotes: [],
  },
  zeroItems: {
    title: '零费用样本',
    dateLabel: '周五晚',
    memberCount: 4,
    budgetCap: 100,
    totalDistanceKm: 1.8,
    intensityLabel: '轻松',
    weatherSummary: '晴',
    stops: [],
    budgetLines: [],
    customNotes: [],
  },
  largeDecimal: {
    title: '大额浮点样本',
    dateLabel: '小长假',
    memberCount: 6,
    budgetCap: 1250.5,
    totalDistanceKm: 42.3,
    intensityLabel: '均衡',
    weatherSummary: '阴',
    stops: [],
    budgetLines: [
      { category: 'food', label: '三餐', amount: 312.35 },
      { category: 'ticket', label: '套票', amount: 280.4 },
      { category: 'transport', label: '高铁与接驳', amount: 405.25 },
    ],
    customNotes: [],
  },
};
