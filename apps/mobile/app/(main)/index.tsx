import { useState } from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import type { ActivityCategory, BudgetSummary } from '@agree-then-go/domain';
import { useInviteFeature } from '../../src/features/auth-friends';
import { useTodosFeature } from '../../src/features/collab-todo';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../src/services';
import { ActivityArtwork } from '../../src/design-system/ActivityArtwork';
import {
  BUDGET_UNAVAILABLE_LABEL,
  formatActivityListBudget,
  MemberStack,
  readCommitErrorReason,
  yuan,
} from '../../src/design-system/PlanningCards';
import { Banner, Button, Card, Copy, Field, Glyph, IconButton, Notice, Screen, Sheet } from '../../src/design-system/primitives';
import { skin } from '../../src/design-system/theme';

type Panel = 'activities' | 'create' | 'join' | 'invite' | 'todos';
const categories: readonly [ActivityCategory, string][] = [
  ['outing', '周末出游'], ['dining', '聚餐'], ['team_building', '团建'], ['short_trip', '短途旅行'], ['study', '学习'],
];

export default function Home() {
  const router = useRouter();
  const { overview, activities, activeActivityId, lastError } = useAppStore();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [switching, setSwitching] = useState(false);
  const todo = useTodosFeature();
  const invite = useInviteFeature();
  const show = (next: Panel | null) => { setError(''); setPanel(next); };

  const refresh = async () => {
    setRefreshing(true);
    setError('');
    try { await appStore.refreshActivities(true); }
    catch { setError('活动加载失败，请重试。'); }
    finally { setRefreshing(false); }
  };
  const select = async (id: string) => {
    setSwitching(true);
    try { await appStore.selectActivity(id); show(null); }
    catch { setError('活动加载失败，请重试。'); }
    finally { setSwitching(false); }
  };
  const activity = overview?.activity;
  const members = overview?.members ?? [];
  const budgetSummary: BudgetSummary | null = overview?.budgetSummary ?? null;
  const commitErrorReason = readCommitErrorReason(overview);
  return <Screen refreshing={refreshing} onRefresh={() => void refresh()}>
    <View style={skin.spread}><Copy variant="heading">合意成行</Copy>
      <IconButton label="待办提醒" icon="notifications-outline" badge={todo.bellBadgeCount} onPress={() => show('todos')} />
    </View>
    {!panel && (error || lastError) ? <Banner>{error || lastError}</Banner> : null}
    {activity ? <>
      <View style={skin.spread}><View style={[skin.grow, skin.fine]}>
        <Copy variant="hero">{activity.title}</Copy>
        <Copy tone="muted">{activity.city} · {activity.dateLabel}</Copy>
      </View><IconButton label="切换活动" icon="swap-horizontal-outline" onPress={() => show('activities')} /></View>
      <ActivityArtwork />
      <View style={skin.spread}><MemberStack members={members} /><Copy variant="small" tone="muted">
        {members.length} 人 · {members.filter((m) => m.confirmed).length} 人已确认
      </Copy></View>
      <Card><View style={skin.spread}><View style={[skin.row, skin.grow]}>
        <Glyph name="wallet-outline" tone={budgetSummary ? 'primary' : 'amber'} />
        <View style={skin.grow}>
          <Copy variant="title" tone={budgetSummary ? undefined : 'amber'}>
            {budgetSummary ? yuan(budgetSummary.perPersonTotal) : BUDGET_UNAVAILABLE_LABEL}
          </Copy>
          <Copy variant="small" tone={budgetSummary?.isOverBudget ? 'danger' : 'muted'} lines={2}>
            {budgetSummary
              ? '人均预算 · 上限 ' + yuan(budgetSummary.budgetCap)
              : commitErrorReason ?? '当前版本不可读，请前往行程页切换至可用方案'}
          </Copy>
        </View>
      </View><IconButton label="查看行程预算" icon="chevron-forward" onPress={() => router.navigate('/plan')} /></View></Card>
      <Button label="查看行程" icon="arrow-forward" onPress={() => router.navigate('/plan')} />
      <Button label="邀请好友" kind="secondary" icon="person-add-outline" onPress={() => show('invite')} />
      <Card><View style={skin.spread}><View style={[skin.row, skin.grow]}><Glyph name="checkbox-outline" tone="primary" />
        <View style={skin.grow}><Copy variant="title">待办 {todo.bellBadgeCount} 项</Copy>
          <Copy variant="small" tone="muted" lines={1}>{todo.previewTodos[0]?.title ?? '暂无未完成事项'}</Copy></View>
      </View><IconButton label="查看待办" icon="chevron-forward" onPress={() => show('todos')} /></View></Card>
    </> : activeActivityId
      ? <Notice icon="cloud-download-outline" title="活动详情尚未载入" detail="重新连接后可继续规划。" action={() => void refresh()} />
      : <><ActivityArtwork showLabel={false} /><Notice icon="compass-outline" title="发起第一场活动" detail="创建活动，或输入好友发来的邀请码。"
        actionLabel="发起活动" action={() => show('create')} />
        <Button label="输入邀请码" kind="secondary" onPress={() => show('join')} />
        <Button label="刷新活动" kind="plain" onPress={() => void refresh()} loading={refreshing} /></>}
    <Sheet title="我的活动" visible={panel === 'activities'} onClose={() => show(null)}>
      {error ? <Banner>{error}</Banner> : null}
      {activities.map((entry) => {
        const { activity: item } = entry;
        const itemBudget: BudgetSummary | null = entry.budgetSummary ?? null;
        return <Button key={item.id}
          label={item.title + ' · ' + formatActivityListBudget(itemBudget) + (item.id === activeActivityId ? ' · 当前' : '')}
          disabled={switching} kind="secondary" onPress={() => void select(item.id)} />;
      })}
      <Button label="发起活动" onPress={() => show('create')} />
      <Button label="输入邀请码" kind="plain" onPress={() => show('join')} />
    </Sheet>
    {panel === 'create' && <CreateActivity onClose={() => show(null)} />}
    {panel === 'join' && <JoinActivity onClose={() => show(null)} />}
    <Sheet title="邀请与分享" visible={panel === 'invite'} onClose={() => show(null)}>
      {activity && <Card><Copy variant="number">{activity.inviteCode}</Copy><Copy tone="muted">好友可凭邀请码加入活动。</Copy></Card>}
      {invite.error && <Banner>{invite.error}</Banner>}
      {invite.feedback && <Banner tone="teal">{invite.feedback}</Banner>}
      <Button label="复制邀请文案" icon="copy-outline" onPress={() => void invite.copyInviteText()} />
    </Sheet>
    <Sheet title="待办提醒" visible={panel === 'todos'} onClose={() => show(null)}>
      {todo.error && <Banner>{todo.error}</Banner>}
      {todo.todos.length ? todo.todos.map((item) => <Card key={item.id}><View style={skin.spread}>
        <Copy variant="title" style={skin.grow}>{item.title}</Copy>
        <Copy variant="small" tone={item.done ? 'teal' : 'muted'}>{item.done ? '已完成' : '待完成'}</Copy>
      </View><Copy tone="muted">{item.dueLabel} · {item.assigneeName}</Copy></Card>)
        : <Copy tone="muted">当前没有待办事项。</Copy>}
    </Sheet>
  </Screen>;
}

function CreateActivity({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [city, setCity] = useState('');
  const [dateLabel, setDate] = useState('');
  const [budget, setBudget] = useState('');
  const [category, setCategory] = useState<ActivityCategory>('outing');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const create = async () => {
    const amount = Number(budget);
    if (![title, city, dateLabel, budget].every((value) => value.trim()) || !Number.isFinite(amount) || amount < 0) {
      setError('请填写活动名称、城市、日期和有效的人均预算上限。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { activity } = await apiClient.createActivity({ title: title.trim(), city: city.trim(), dateLabel: dateLabel.trim(), budgetCap: amount, category });
      onClose();
      try { await appStore.refreshActivities(); } finally { await appStore.selectActivity(activity.id); }
    } catch (err) { setError(err instanceof ApiClientError ? err.message : '创建活动失败，请重试。'); }
    finally { setSaving(false); }
  };
  return <Sheet title="发起活动" visible onClose={saving ? () => undefined : onClose}>
    <Field label="活动名称" value={title} onChangeText={setTitle} maxLength={80} />
    <Field label="城市" value={city} onChangeText={setCity} />
    <Field label="活动日期" value={dateLabel} onChangeText={setDate} placeholder="例如 1 月 16 日" />
    <Field label="人均预算上限" value={budget} onChangeText={setBudget} keyboardType="decimal-pad" />
    <Button label={'类型 · ' + categories.find(([key]) => key === category)?.[1]} kind="secondary"
      onPress={() => {
        const next = categories[(categories.findIndex(([key]) => key === category) + 1) % categories.length];
        if (next) setCategory(next[0]);
      }} />
    {budget !== '' && Number.isFinite(Number(budget)) && Number(budget) >= 0 ? <Copy variant="small" tone="muted">上限 {yuan(Number(budget))} / 人</Copy> : null}
    {error && <Banner>{error}</Banner>}
    <Button label="创建活动" loading={saving} onPress={() => void create()} />
  </Sheet>;
}

function JoinActivity({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState('');
  const invite = useInviteFeature();
  return <Sheet title="加入活动" visible onClose={onClose}>
    <Field label="邀请码或邀请链接" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} />
    {invite.error && <Banner>{invite.error}</Banner>}
    <Button label="加入活动" loading={invite.joining} onPress={() => void invite.joinByCodeOrLink(code).then((item) => { if (item) onClose(); })} />
  </Sheet>;
}
