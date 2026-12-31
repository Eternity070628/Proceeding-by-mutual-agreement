import type { ActivityCategory, IntakeQuestion } from '../types';
import { ConsensusDomainError } from './errors';
import { groupAnswerWindows, parseTimeRanges } from './dimensionAnalyzers';

export interface NormalizedIntakeAnswer {
  selectedOptions: string[];
  customText: string;
  combinedAnswers: string[];
}

/**
 * Validates and normalizes a single structured intake response.
 * Rejects submissions where both selected options and custom text are blank.
 */
export function validateIntakeAnswer(
  selectedOptions: readonly string[],
  customText?: string,
): NormalizedIntakeAnswer {
  const dedupedOptions: string[] = [];
  const seen = new Set<string>();

  for (const raw of selectedOptions) {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      dedupedOptions.push(trimmed);
    }
  }

  const normalizedCustom = (customText ?? '').trim();

  if (dedupedOptions.length === 0 && normalizedCustom.length === 0) {
    throw new ConsensusDomainError(
      'INTAKE_EMPTY_ANSWER',
      '请至少勾选一个选项，或在输入框填写补充说明后再提交',
      'selectedOptions',
    );
  }

  const combinedAnswers = [...dedupedOptions];
  if (normalizedCustom.length > 0 && !seen.has(normalizedCustom)) {
    combinedAnswers.push(normalizedCustom);
  }

  return {
    selectedOptions: dedupedOptions,
    customText: normalizedCustom,
    combinedAnswers,
  };
}

/** Check the current time question before locking. A note can accompany a valid choice. */
export function validateGroupTimeAnswer(
  question: IntakeQuestion,
  { selectedOptions, customText }: NormalizedIntakeAnswer,
): void {
  if ((!question.multiSelect && selectedOptions.length > 1) ||
      selectedOptions.some((value) => !question.options.some((option) => option.trim() === value))) {
    throw new ConsensusDomainError(
      'VALIDATION_ERROR', '请按本题要求选择有效的时间选项', 'selectedOptions',
    );
  }
  if (customText && !question.allowCustomText) {
    throw new ConsensusDomainError(
      'VALIDATION_ERROR', '本题不支持自填时间，请选择已有选项', 'customText',
    );
  }
  const invalidClock = /\d[:：]\d/.test(customText) && !parseTimeRanges([customText], true).length;
  const knownWindows = !selectedOptions.length || parseTimeRanges(selectedOptions).length > 0;
  if (invalidClock || (knownWindows && !groupAnswerWindows(selectedOptions, customText).length)) {
    throw new ConsensusDomainError(
      'VALIDATION_ERROR', '请填写有效的可用时段，例如 09:00-12:00', 'customText',
    );
  }
}

const ACTIVITY_OPTIONS_BY_CATEGORY: Record<ActivityCategory, string[]> = {
  outing: ['轻松散步拍照', '户外徒步高强度', '室内展馆手作', '自然风光打卡'],
  dining: ['安静包间聊天', '热气腾腾火锅烧烤', '特色地方菜探索', '甜品咖啡慢坐'],
  team_building: ['轻松破冰桌游', '户外拓展高强度', '创意手工体验', '城市定向打卡'],
  short_trip: ['慢节奏度假放空', '紧凑打卡多景点', '文化古迹探索', '自然山水路线'],
  study: ['安静图书馆自习', '咖啡馆讨论协作', '集中冲刺高强度', '轻松交流复盘'],
};

/**
 * Generates standard multi-member collaborative intake questions for a given activity category.
 */
export function createGroupIntakeQuestions(category: ActivityCategory): IntakeQuestion[] {
  const activityOptions = ACTIVITY_OPTIONS_BY_CATEGORY[category];
  const rawQuestions: Array<Omit<IntakeQuestion, 'stepIndex' | 'totalSteps'>> = [
    {
      key: 'group_time',
      dimension: 'time',
      prompt: '你更方便的集合与活动时段是？',
      options: ['上午出发（09:00-12:00）', '午后出发（13:30-18:00）', '傍晚夜场（18:00-22:00）', '全天都可以'],
      multiSelect: true,
      allowCustomText: true,
    },
    {
      key: 'group_activity',
      dimension: 'activity',
      prompt: '本次活动你更偏向哪种玩法与节奏？',
      options: activityOptions,
      multiSelect: true,
      allowCustomText: true,
    },
    {
      key: 'group_food',
      dimension: 'food',
      prompt: '餐饮口味或忌口有哪些需要提前照顾？',
      options: ['清淡不吃辣', '微辣皆可', '爱甜品饮品', '有素食/海鲜忌口'],
      multiSelect: true,
      allowCustomText: true,
    },
    {
      key: 'group_budget',
      dimension: 'budget',
      prompt: '你能接受的人均预算区间大约是？',
      options: ['100元以内', '100-200元', '200-350元', '350元以上'],
      multiSelect: true,
      allowCustomText: true,
    },
  ];

  const totalSteps = rawQuestions.length;
  return rawQuestions.map((question, index) => ({
    ...question,
    stepIndex: index,
    totalSteps,
  }));
}
