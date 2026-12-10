import type { ConflictDimension, MemberPosition, VoteOptionDefinition } from '../types';

export type TimeBucket = 'morning' | 'afternoon' | 'evening';
export type ActivityPole = 'relaxed_indoor' | 'high_outdoor';

export interface BudgetRange {
  min: number;
  max: number;
}

export function hasExactIntersection(answerSets: readonly (readonly string[])[]): boolean {
  const first = answerSets[0];
  if (!first || first.length === 0) {
    return false;
  }
  return first.some((item) => answerSets.every((set) => set.includes(item)));
}

export function hasCommonToken(answerSets: readonly (readonly string[])[]): boolean {
  const first = answerSets[0];
  if (!first) {
    return false;
  }
  const rest = answerSets.slice(1);
  return first.some((a) =>
    rest.every((list) => list.some((b) => a.includes(b) || b.includes(a))),
  );
}

export function extractTimeBuckets(answers: readonly string[]): Set<TimeBucket> {
  const buckets = new Set<TimeBucket>();
  for (const raw of answers) {
    const text = raw.toLowerCase();
    if (text.includes('全天') || text.includes('都可以') || text.includes('随时')) {
      buckets.add('morning');
      buckets.add('afternoon');
      buckets.add('evening');
      continue;
    }
    if (
      text.includes('上午') ||
      text.includes('早上') ||
      text.includes('早起') ||
      /\b0?[789]:\d{2}/.test(text) ||
      /\b1[01]:\d{2}/.test(text)
    ) {
      buckets.add('morning');
    }
    if (
      text.includes('午后') ||
      text.includes('下午') ||
      text.includes('中午') ||
      /\b1[234567]:\d{2}/.test(text)
    ) {
      buckets.add('afternoon');
    }
    if (
      text.includes('傍晚') ||
      text.includes('晚上') ||
      text.includes('夜场') ||
      text.includes('晚间') ||
      /\b(18|19|20|21|22|23):\d{2}/.test(text)
    ) {
      buckets.add('evening');
    }
  }
  return buckets;
}

export function extractActivityPoles(answers: readonly string[]): Set<ActivityPole> {
  const poles = new Set<ActivityPole>();
  for (const text of answers) {
    if (
      text.includes('轻松') ||
      text.includes('慢节奏') ||
      text.includes('放空') ||
      text.includes('室内') ||
      text.includes('安静') ||
      text.includes('桌游') ||
      text.includes('手作')
    ) {
      poles.add('relaxed_indoor');
    }
    if (
      text.includes('高强度') ||
      text.includes('暴走') ||
      text.includes('徒步') ||
      text.includes('紧凑') ||
      text.includes('拓展') ||
      text.includes('冲刺') ||
      text.includes('极限')
    ) {
      poles.add('high_outdoor');
    }
  }
  return poles;
}

export function parseBudgetRanges(answers: readonly string[]): BudgetRange[] {
  const ranges: BudgetRange[] = [];
  for (const text of answers) {
    const rangeMatch = text.match(/(\d+)\s*[-~～到至]\s*(\d+)/);
    if (rangeMatch && rangeMatch[1] && rangeMatch[2]) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      ranges.push({ min: Math.min(a, b), max: Math.max(a, b) });
      continue;
    }
    const maxMatch = text.match(/(\d+)\s*(?:元|块)?\s*(?:以内|以下|封顶|上限)/);
    if (maxMatch && maxMatch[1]) {
      ranges.push({ min: 0, max: Number(maxMatch[1]) });
      continue;
    }
    const minMatch = text.match(/(\d+)\s*(?:元|块)?\s*(?:以上|起步|起)/);
    if (minMatch && minMatch[1]) {
      ranges.push({ min: Number(minMatch[1]), max: 100000 });
      continue;
    }
    const singleMatch = text.match(/(\d+)/);
    if (singleMatch && singleMatch[1]) {
      const val = Number(singleMatch[1]);
      ranges.push({ min: Math.max(0, val - 30), max: val + 30 });
    }
  }
  return ranges;
}

export function rangesOverlap(a: readonly BudgetRange[], b: readonly BudgetRange[]): boolean {
  return a.some((ra) => b.some((rb) => ra.min <= rb.max && rb.min <= ra.max));
}

export function hasFoodHardConflict(positions: readonly MemberPosition[]): boolean {
  let hasStrictVegan = false;
  let hasHeavyMeatHotpot = false;
  let hasMustSpicy = false;
  let hasStrictlyNoSpicyVenue = false;

  for (const pos of positions) {
    const joined = pos.answers.join(' ');
    if (joined.includes('纯素食店') || joined.includes('必须全素')) {
      hasStrictVegan = true;
    }
    if (joined.includes('纯烧烤') || joined.includes('全肉自助') || joined.includes('重油重辣火锅')) {
      hasHeavyMeatHotpot = true;
    }
    if (joined.includes('必须吃重辣') || joined.includes('非川渝重辣不可')) {
      hasMustSpicy = true;
    }
    if (joined.includes('绝不进辣锅店') || joined.includes('严格忌辣环境')) {
      hasStrictlyNoSpicyVenue = true;
    }
  }

  return (hasStrictVegan && hasHeavyMeatHotpot) || (hasMustSpicy && hasStrictlyNoSpicyVenue);
}

export function buildVoteOptionsFromPositions(
  dimension: ConflictDimension,
  positions: readonly MemberPosition[],
): VoteOptionDefinition[] {
  const tally = new Map<string, number>();
  for (const pos of positions) {
    for (const answer of pos.answers) {
      tally.set(answer, (tally.get(answer) ?? 0) + 1);
    }
  }

  const ranked = [...tally.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label]) => label);

  const distinctTop = ranked.slice(0, 2);
  if (distinctTop.length < 2) {
    return [
      { id: `opt_${dimension}_a`, label: distinctTop[0] ?? '方案 A' },
      { id: `opt_${dimension}_b`, label: '折中备选方案' },
    ];
  }

  return [
    {
      id: `opt_${dimension}_a`,
      label: distinctTop[0] ?? '方案 A',
      description: `优先满足「${distinctTop[0] ?? '方案 A'}」偏好`,
    },
    {
      id: `opt_${dimension}_b`,
      label: distinctTop[1] ?? '方案 B',
      description: `优先满足「${distinctTop[1] ?? '方案 B'}」偏好`,
    },
  ];
}
