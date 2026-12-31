import type { ConflictDimension, MemberPosition, VoteOptionDefinition } from '../types';

export type ActivityPole = 'relaxed_indoor' | 'high_outdoor';

export interface Interval {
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

// Time windows are half-open. A shared endpoint alone gives no time to meet.
// Intake must not turn an invalid interval into a broad keyword match.
export function parseTimeRanges(answers: readonly string[], strict = false): Interval[] {
  const ranges: Interval[] = [];
  for (const text of answers) {
    const windows = text.matchAll(
      /\b(\d{1,2})[:：](\d{2})\s*[-~～到至–—]\s*(\d{1,2})[:：](\d{2})\b/g,
    );
    let explicit = false;
    for (const [, h1, m1, h2, m2] of windows) {
      if (Number(h1) > 23 || Number(h2) > 23 || Number(m1) > 59 || Number(m2) > 59) {
        if (strict) return [];
        continue;
      }
      explicit = true;
      const min = Number(h1) * 60 + Number(m1);
      const max = Number(h2) * 60 + Number(m2);
      if (min < max) ranges.push({ min, max });
      else if (strict) return [];
    }
    if (explicit) continue;

    if (/全天|都可以|随时/.test(text)) ranges.push({ min: 0, max: 1440 });
    if (/上午|早上|早起|\b(?:0?[789]|1[01]):\d{2}/.test(text)) ranges.push({ min: 0, max: 720 });
    if (/午后|下午|中午|\b1[2-7]:\d{2}/.test(text)) ranges.push({ min: 720, max: 1080 });
    if (/傍晚|晚上|夜场|晚间|\b(?:1[89]|2[0-3]):\d{2}/.test(text)) ranges.push({ min: 1080, max: 1440 });
  }
  return ranges;
}

/** Restrict selected windows only for explicit limits. Ordinary notes never expand them. */
export function groupAnswerWindows(selected: readonly string[], note: string): Interval[] {
  const choices = parseTimeRanges(selected);
  const limits: Interval[] = [];
  const busy: Interval[] = [];
  for (const part of note.split(/[，,；;。\n]/)) {
    const text = part.trim();
    const ranges = parseTimeRanges([text], true);
    if (/^(?:忙|没空|不可用|有事)|(?:[^不]忙碌?|没空|不可用|有事)$/.test(text)) {
      busy.push(...ranges);
    } else if (!selected.length || /^(?:只限|只能|仅限|仅能|只可以)/.test(text)) {
      limits.push(...ranges);
    }
  }
  const available = choices.length && limits.length
    ? intersectRanges([choices, limits], 'half-open')
    : union(choices.length ? choices : limits);
  const blocked = union(busy);
  const free: Interval[] = [];
  let i = 0;
  for (const { min, max } of available) {
    let start = min;
    while (i < blocked.length && blocked[i]!.min < max) {
      const gap = blocked[i]!;
      if (gap.min > start) free.push({ min: start, max: gap.min });
      start = Math.max(start, gap.max);
      if (start >= max) break;
      i++;
    }
    if (start < max) free.push({ min: start, max });
  }
  return free;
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

const amount = String.raw`(?:[¥￥]\s*)?(\d+(?:\.\d+)?)(?:\s*[元块])?`;
const budgetInterval = new RegExp(amount + String.raw`\s*[-~～到至–—]\s*` + amount);
const upperBudget = new RegExp(amount + String.raw`\s*(?:以内|以下|封顶|上限)`);
const lowerBudget = new RegExp(amount + String.raw`\s*(?:以上|起步|起)`);

export function parseBudgetRanges(answers: readonly string[]): Interval[] {
  const ranges: Interval[] = [];
  for (const text of answers) {
    const rangeMatch = text.match(budgetInterval);
    if (rangeMatch && rangeMatch[1] && rangeMatch[2]) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      ranges.push({ min: Math.min(a, b), max: Math.max(a, b) });
      continue;
    }
    const maxMatch = text.match(upperBudget);
    if (maxMatch && maxMatch[1]) {
      ranges.push({ min: 0, max: Number(maxMatch[1]) });
      continue;
    }
    const minMatch = text.match(lowerBudget);
    if (minMatch && minMatch[1]) {
      ranges.push({ min: Number(minMatch[1]), max: Infinity });
      continue;
    }
    const singleMatch = text.match(/(\d+(?:\.\d+)?)/);
    if (singleMatch && singleMatch[1]) {
      const val = Number(singleMatch[1]);
      ranges.push({ min: Math.max(0, val - 30), max: val + 30 });
    }
  }
  return ranges;
}

function union(ranges: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const range of [...ranges].sort((a, b) => a.min - b.min)) {
    const last = result.at(-1);
    if (last && range.min <= last.max) {
      last.max = Math.max(last.max, range.max);
    } else {
      result.push({ ...range });
    }
  }
  return result;
}

// Combine each person's alternatives before intersecting across the whole group.
export function hasCommonRange(choices: Interval[][], endpoints: 'closed' | 'half-open'): boolean {
  return intersectRanges(choices, endpoints).length > 0;
}

function intersectRanges(choices: Interval[][], endpoints: 'closed' | 'half-open'): Interval[] {
  let common = union(choices[0] ?? []);
  for (const ranges of choices.slice(1)) {
    const next: Interval[] = [];
    const options = union(ranges);
    let i = 0;
    let j = 0;
    while (i < common.length && j < options.length) {
      const a = common[i]!;
      const b = options[j]!;
      const min = Math.max(a.min, b.min);
      const max = Math.min(a.max, b.max);
      if (min < max || (endpoints === 'closed' && min === max)) next.push({ min, max });
      if (a.max <= b.max) i++;
      if (b.max <= a.max) j++;
    }
    if (!next.length) return [];
    common = next;
  }
  return common;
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
