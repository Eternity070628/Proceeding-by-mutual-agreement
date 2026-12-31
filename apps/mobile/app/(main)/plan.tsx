import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import type { BudgetSummary, PlanCommit } from '@agree-then-go/domain';
import { appStore, useAppStore } from '../../src/services';
import { useConsensusFeature } from '../../src/features/collab-todo';
import {
  BudgetGaugeCard,
  ProvenanceBadge,
  readCommitErrorReason,
  RouteTopologyMap,
  yuan,
} from '../../src/design-system/PlanningCards';
import { Glass } from '../../src/design-system/Glass';
import { Banner, Button, Card, ConfirmSheet, Copy, IconButton, Notice, Screen, Sheet } from '../../src/design-system/primitives';
import { skin } from '../../src/design-system/theme';

export default function Plan() {
  const router = useRouter();
  const { overview, activeActivityId, lastError } = useAppStore();
  const { contingencyStatus, error: branchError, requestContingencyToggle, contingencyConfirmSheet } = useConsensusFeature();
  const [versions, setVersions] = useState(false);
  const [stopId, setStopId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const refresh = async () => {
    setRefreshing(true);
    setError('');
    try { await appStore.refreshActiveActivity(); }
    catch { setError('行程同步失败，请重试。'); }
    finally { setRefreshing(false); }
  };
  const commit: PlanCommit | null = overview?.activeCommit ?? null;
  const budgetSummary: BudgetSummary | null = overview?.budgetSummary ?? null;
  const commitErrorReason = readCommitErrorReason(overview);
  const branch = overview?.activity.activeBranch;
  const selectedStop = commit?.snapshot.stops.find((stop) => stop.id === stopId);
  return <Screen refreshing={refreshing} onRefresh={() => void refresh()}>
    <View style={skin.spread}>
      <Copy variant="hero">行程</Copy>
      {overview && <Glass><Button kind="plain" label={branch === 'plan-b' ? '应急方案' : '当前方案'} icon="chevron-down" onPress={() => setVersions(true)} /></Glass>}
    </View>
    {(error || branchError || lastError) ? <Banner>{error || branchError || lastError}</Banner> : null}
    {overview ? <>
      {commit ? <>
        <View style={skin.spread}><View style={[skin.grow, skin.fine]}><Copy variant="title">{commit.snapshot.title}</Copy>
          <Copy variant="small" tone="muted">{commit.snapshot.dateLabel} · {commit.versionLabel} · {commit.shortHash}</Copy></View>
          <ProvenanceBadge provenance={commit.provenance} /></View>
        {commit.snapshot.stops.length ? <>
          <RouteTopologyMap stops={commit.snapshot.stops} totalDistanceKm={commit.snapshot.totalDistanceKm} />
          <Card><Copy variant="title">站点时间轴</Copy>
            {commit.snapshot.stops.map((stop, index) => <View key={stop.id} style={skin.row}>
              <Copy variant="small" tone="primary">{index + 1}</Copy>
              <Copy variant="title" style={skin.grow}>{stop.startTime} · {stop.title}</Copy>
              <IconButton label={stop.title + '详情'} icon="chevron-forward" onPress={() => setStopId(stop.id)} />
            </View>)}
          </Card>
        </> : <Notice icon="map-outline" title="当前版本还没有站点" detail="发布包含站点的方案后，这里会显示路线和时间轴。" />}
      </> : <>
        <View style={skin.fine}>
          <Copy variant="title">{overview.activity.title}</Copy>
          <Copy variant="small" tone="muted">{overview.activity.city} · {overview.activity.dateLabel}</Copy>
        </View>
        <Notice icon="alert-circle-outline" title="当前方案版本不可读"
          detail={commitErrorReason ?? '当前版本快照损坏或暂不可读取，可切换至其他可用方案继续查看。'}
          actionLabel="切换方案" action={() => setVersions(true)} />
      </>}
      <BudgetGaugeCard
        summary={budgetSummary}
        budgetLines={commit?.snapshot.budgetLines ?? []}
        versionLabel={commit?.versionLabel ?? (overview.activity.activeCommitId ? '版本不可读' : null)}
        unavailableReason={commitErrorReason}
      />
      {overview.weather && <Card><View style={skin.spread}><Copy variant="title">目的地天气</Copy>
        <ProvenanceBadge provenance={overview.weather.provenance} /></View>
        <Copy>{overview.weather.condition}</Copy><Copy tone="muted">{overview.weather.advisory}</Copy>
      </Card>}
    </> : <Notice icon="map-outline" title={activeActivityId ? '行程详情尚未载入' : '还没有选中的活动'}
      actionLabel={activeActivityId ? '重新加载' : '返回首页'} action={() => { if (activeActivityId) void refresh(); else router.navigate('/'); }} />}
    <Sheet title="切换方案" visible={versions} onClose={() => setVersions(false)}>
      <Copy tone="muted">
        {(branch === 'plan-b' ? '当前使用应急方案' : '当前使用主方案') + ' · ' + (commit?.versionLabel ?? '当前版本不可读')}
      </Copy>
      {branch === 'plan-b' || contingencyStatus?.hasPlanB
        ? <Button label={branch === 'plan-b' ? '切回主方案' : '切换至应急方案'} onPress={() => {
          setVersions(false);
          requestContingencyToggle(branch !== 'plan-b');
        }} />
        : <Copy tone="muted">暂未创建应急方案。</Copy>}
      <Copy variant="small" tone="muted">完整版本历史将在行程服务接入后开放。</Copy>
    </Sheet>
    {selectedStop && <Sheet title={selectedStop.title} visible onClose={() => setStopId(null)}>
      <Copy variant="title">{selectedStop.startTime} · {selectedStop.durationLabel}</Copy>
      {selectedStop.location.address ? <Copy>{selectedStop.location.address}</Copy> : null}
      {selectedStop.description ? <Copy tone="muted">{selectedStop.description}</Copy> : null}
      {selectedStop.transitBefore && <Copy tone="muted">{selectedStop.transitBefore.time} · {selectedStop.transitBefore.title}</Copy>}
      {selectedStop.costPerPerson > 0 && <Copy>人均 {yuan(selectedStop.costPerPerson)}</Copy>}
    </Sheet>}
    <ConfirmSheet {...contingencyConfirmSheet} />
  </Screen>;
}
