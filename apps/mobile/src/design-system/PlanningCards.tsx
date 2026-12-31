import { useState } from 'react';
import { Pressable, StyleSheet, View, type DimensionValue } from 'react-native';
import type {
  ActivityMember,
  BudgetGaugeCardProps,
  BudgetLineItem,
  BudgetSummary,
  ConflictVoteCardProps,
  ItineraryStop,
  PendingProposal,
  ProvenanceBadgeProps,
} from '@agree-then-go/domain';
import { Banner, Button, Card, Copy, Glyph } from './primitives';
import { color, metrics, radius, skin, space } from './theme';

export const BUDGET_UNAVAILABLE_LABEL = '预算暂不可用';

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 2, minimumFractionDigits: 0 });
export const yuan = (n: number) => currency.format(n);
const percent = (n: number): DimensionValue => Math.max(0, Math.min(100, n)) + '%' as DimensionValue;
const sources = { user: '成员提交', 'rule-engine': '本地规则', deepseek: 'DeepSeek', qwen: '通义千问',
  doubao: '豆包', tavily: 'Tavily', 'open-meteo': 'Open-Meteo', amap: '高德地图' } as const;

export function readCommitErrorReason(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('commitError' in value)) return null;
  const err = value.commitError;
  if (typeof err !== 'object' || err === null || !('reason' in err)) return null;
  return typeof err.reason === 'string' && err.reason.trim() ? err.reason.trim() : null;
}

export function formatActivityListBudget(summary: BudgetSummary | null | undefined): string {
  return summary == null ? BUDGET_UNAVAILABLE_LABEL : '人均 ' + yuan(summary.perPersonTotal);
}

export function ProvenanceBadge({ provenance }: ProvenanceBadgeProps) {
  return <View style={styles.tag}><Copy variant="small" tone="primary">{sources[provenance.source]}</Copy></View>;
}

export function MemberStack({ members }: { members: readonly ActivityMember[] }) {
  return <View style={styles.avatars} accessibilityLabel={members.map((m) => m.nickname).join('、')}>
    {members.slice(0, 5).map((m) =>
      <View key={m.userId} style={[styles.avatar, m.confirmed && styles.confirmed]}>
        <Copy variant="small" tone={m.confirmed ? 'teal' : 'primary'}>{Array.from(m.nickname)[0] ?? '·'}</Copy>
      </View>)}
    {members.length > 5 && <View style={styles.avatar}><Copy variant="small">+{members.length - 5}</Copy></View>}
  </View>;
}

export type AdaptiveBudgetGaugeCardProps = Omit<BudgetGaugeCardProps, 'summary' | 'budgetLines' | 'versionLabel'> & {
  summary: BudgetSummary | null;
  budgetLines?: readonly BudgetLineItem[];
  versionLabel?: string | null;
  unavailableReason?: string | null;
};

export function BudgetGaugeCard({
  summary,
  budgetLines = [],
  versionLabel,
  unavailableReason,
}: AdaptiveBudgetGaugeCardProps) {
  if (!summary) {
    return <Card>
      <View style={skin.spread}>
        <Copy variant="title">人均预算</Copy>
        {versionLabel ? <Copy variant="small" tone="muted">{versionLabel}</Copy> : null}
      </View>
      <Copy variant="title" tone="amber">{BUDGET_UNAVAILABLE_LABEL}</Copy>
      <Copy variant="small" tone="muted">
        {unavailableReason ?? '当前版本快照不可读，切换至可用方案后将恢复预算计算。'}
      </Copy>
    </Card>;
  }
  const { ratios } = summary;
  return <Card>
    <View style={skin.spread}>
      <Copy variant="title">人均预算</Copy>
      {versionLabel ? <Copy variant="small" tone="muted">{versionLabel}</Copy> : null}
    </View>
    <View style={skin.spread}>
      <Copy variant="number">{yuan(summary.perPersonTotal)}</Copy>
      <View><Copy variant="small" tone="muted">上限 {yuan(summary.budgetCap)}</Copy>
        <Copy variant="small" tone={summary.isOverBudget ? 'danger' : 'muted'}>
          {summary.isOverBudget ? '超出' : '余量'} {yuan(Math.abs(summary.remaining))}
        </Copy>
      </View>
    </View>
    <View style={styles.track} accessibilityLabel={'人均 ' + yuan(summary.perPersonTotal) + '，上限 ' + yuan(summary.budgetCap)}>
      <View style={[styles.bar, { width: percent(ratios.foodPct + ratios.ticketPct + ratios.transportPct) }, summary.isOverBudget && styles.over]} />
    </View>
    {budgetLines.length === 0 ? <Copy variant="small" tone="muted">当前版本暂无计价明细。</Copy> :
      <Copy variant="small" tone="muted">餐饮 {yuan(summary.foodTotal)} · 门票 {yuan(summary.ticketTotal)} · 交通 {yuan(summary.transportTotal)}</Copy>}
  </Card>;
}

interface Point { x: number; y: number }
function project(stops: readonly ItineraryStop[], width: number, height: number): Point[] {
  const lng = stops.map((stop) => stop.location.lng);
  const lat = stops.map((stop) => stop.location.lat);
  const valid = stops.every((stop) => {
    const { lat: y, lng: x } = stop.location;
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90;
  });
  const left = Math.min(...lng);
  const right = Math.max(...lng);
  const north = Math.max(...lat);
  const south = Math.min(...lat);
  const pad = 32;
  if (!valid || (left === right && north === south)) {
    return stops.map((_, index) => ({ x: pad + (width - 2 * pad) * ((index % 2) ? 0.7 : 0.3),
      y: stops.length === 1 ? height / 2 : pad + index / (stops.length - 1) * (height - 2 * pad) }));
  }
  return stops.map(({ location: { lat: y, lng: x } }) => ({
    x: left === right ? width / 2 : pad + (x - left) / (right - left) * (width - 2 * pad),
    y: north === south ? height / 2 : pad + (north - y) / (north - south) * (height - 2 * pad),
  }));
}

export function RouteTopologyMap({ stops, totalDistanceKm }: { stops: readonly ItineraryStop[]; totalDistanceKm: number }) {
  const [width, setWidth] = useState(0);
  const height = 180;
  const points = width > 64 ? project(stops, width, height) : [];
  return <View style={styles.mapCard}>
    <View style={styles.map} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityLabel={'路线示意，' + stops.map((s) => s.title).join('，')}>
      <View style={[styles.contour, styles.contourTop]} /><View style={[styles.contour, styles.contourBottom]} />
      {points.slice(1).map((to, i) => {
        const from = points[i]!;
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        return <View key={stops[i + 1]!.id} style={[styles.segment, { width: length, top: (from.y + to.y) / 2 - 2,
          left: (from.x + to.x - length) / 2, transform: [{ rotate: angle + 'rad' }] }]} />;
      })}
      {points.map((p, i) => <View key={stops[i]!.id} style={[styles.pin, { left: p.x - 13, top: p.y - 13 }]}>
        <Copy variant="small" tone="white">{i + 1}</Copy></View>)}
    </View>
    <View style={[skin.spread, styles.mapFooter]}>
      <Copy variant="small">路线示意 · {stops.length} 站</Copy>
      {totalDistanceKm > 0 && <Copy variant="small" tone="muted">{totalDistanceKm} 公里</Copy>}
    </View>
  </View>;
}

export function ConflictVoteCard({ conflict, voteGroup, submitting, onVote }: ConflictVoteCardProps) {
  if (!voteGroup) {
    const tone = conflict.severity === 'compatible_diff' ? 'teal' : 'amber';
    return <Banner tone={tone}>{conflict.title}{tone === 'amber' ? ' · ' + conflict.resolutionNote : ''}</Banner>;
  }
  return <Card>
    <View style={skin.spread}><Copy variant="title" style={skin.grow}>{voteGroup.title}</Copy>
      <Copy variant="small" tone="primary">{voteGroup.totalVotes} 人已投票</Copy></View>
    {voteGroup.options.map((option) => {
      const share = voteGroup.totalVotes ? Math.round(option.count / voteGroup.totalVotes * 100) : 0;
      return <Pressable key={option.id} onPress={() => onVote(voteGroup.id, option.id)} disabled={submitting}
        accessibilityRole="button" accessibilityState={{ selected: option.selectedByMe, disabled: submitting }}
        accessibilityLabel={option.label + '，' + option.count + ' 票'}
        style={({ pressed }) => [styles.option, option.selectedByMe && styles.optionSelected, (pressed || submitting) && styles.dim]}>
        <View style={skin.row}>
          <Glyph name={option.selectedByMe ? 'checkmark-circle' : 'ellipse-outline'} tone={option.selectedByMe ? 'primary' : 'muted'} />
          <Copy variant="title" style={skin.grow}>{option.label}</Copy><Copy variant="small">{option.count} 票 · {share}%</Copy>
        </View>
        <View style={styles.track}><View style={[styles.bar, { width: percent(share) }]} /></View>
        {!!option.voterNames.length && <Copy variant="small" tone="muted">{option.voterNames.join('、')}</Copy>}
      </Pressable>;
    })}
  </Card>;
}

export function ProposalDecisionControls({
  proposal,
  currentUserId,
  canApprove,
  unavailableReason,
  error,
  submittingProposalId,
  onRespond,
}: {
  proposal: PendingProposal;
  currentUserId: string | null;
  canApprove: boolean;
  unavailableReason?: string | null;
  error?: string | null;
  submittingProposalId: string | null;
  onRespond: (proposalId: string, decision: 'approve' | 'reject') => void;
}) {
  const canRespond = proposal.status === 'pending' && currentUserId !== null &&
    proposal.requiredMemberIds.includes(currentUserId);
  const alreadyApproved = currentUserId !== null && proposal.approverIds.includes(currentUserId);
  return <>
    {proposal.status === 'pending' && !canApprove && <Banner tone="amber">
      {unavailableReason
        ? '当前版本不可读（' + unavailableReason + '），暂不可同意此提案，可先切换至可用方案或驳回。'
        : '当前版本不可读，暂不可同意此提案，可先切换至可用方案或驳回。'}
    </Banner>}
    {error && <Banner>{error}</Banner>}
    {canRespond && <>
      <Button label={alreadyApproved ? '你已同意' : '同意提案'}
        disabled={alreadyApproved || !canApprove} loading={submittingProposalId === proposal.id}
        onPress={() => onRespond(proposal.id, 'approve')} />
      <Button label="不同意" kind="secondary" disabled={submittingProposalId !== null}
        onPress={() => onRespond(proposal.id, 'reject')} />
    </>}
  </>;
}

const styles = StyleSheet.create({
  tag: { borderRadius: radius.pill, backgroundColor: color.primarySoft, paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' },
  avatars: { flexDirection: 'row', paddingLeft: 0, flexShrink: 1 },
  avatar: { width: 35, height: 35, marginRight: -3, alignItems: 'center', justifyContent: 'center',
    borderRadius: radius.pill, borderColor: color.surface, borderWidth: 2, backgroundColor: color.primarySoft },
  confirmed: { backgroundColor: color.tealSoft },
  track: { width: '100%', height: 8, backgroundColor: color.primaryTrack, overflow: 'hidden', borderRadius: radius.pill },
  bar: { height: '100%', backgroundColor: color.primary, borderRadius: radius.pill },
  over: { backgroundColor: color.danger },
  mapCard: { overflow: 'hidden', borderRadius: radius.card, borderWidth: 1, borderColor: color.line, backgroundColor: color.surface },
  map: { height: 180, backgroundColor: color.map, overflow: 'hidden' },
  contour: { position: 'absolute', width: '72%', height: 180, borderRadius: 70, backgroundColor: color.mapAccent,
    borderWidth: 2, borderColor: color.mapLine, transform: [{ rotate: '-24deg' }] },
  contourTop: { top: -75, left: -20 },
  contourBottom: { bottom: -110, right: -30 },
  pin: { position: 'absolute', width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center',
    backgroundColor: color.primary, borderWidth: 2, borderColor: color.white },
  segment: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: color.primary },
  mapFooter: { padding: space.md },
  option: { minHeight: metrics.minTarget, padding: space.md, gap: space.sm, borderRadius: radius.field, backgroundColor: color.canvas },
  optionSelected: { backgroundColor: color.primarySoft },
  dim: { opacity: 0.75 },
});
