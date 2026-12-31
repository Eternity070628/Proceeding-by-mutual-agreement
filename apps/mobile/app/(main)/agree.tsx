import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import type { PendingProposal, PlanCommit, PlanSnapshotPatch } from '@agree-then-go/domain';
import { useConsensusFeature } from '../../src/features/collab-todo';
import { useAppStore } from '../../src/services';
import { ConflictVoteCard, MemberStack, readCommitErrorReason, yuan } from '../../src/design-system/PlanningCards';
import { Banner, Button, Card, Copy, Field, IconButton, Notice, Screen, Sheet } from '../../src/design-system/primitives';
import { skin } from '../../src/design-system/theme';

const statuses = { pending: '等待定案', merged: '已达成共识', rejected: '已驳回' } as const;

export default function Agree() {
  const router = useRouter();
  const feature = useConsensusFeature();
  const { consensus, overview, lastError, user, unreadAgreeCount } = useAppStore();
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const voteCards = [...feature.conflictVoteCards].sort((a, b) => Number(!!b.voteGroup) - Number(!!a.voteGroup));
  const proposal = feature.pendingProposals.find((item) => item.id === selected);
  const activeCommit: PlanCommit | null = overview?.activeCommit ?? null;
  const commitErrorReason = readCommitErrorReason(overview);
  const canCreateProposal = Boolean(activeCommit);
  const markRead = feature.markAsRead;
  useFocusEffect(useCallback(() => { if (unreadAgreeCount > 0) markRead(); }, [markRead, unreadAgreeCount]));
  const refresh = async () => {
    setRefreshing(true);
    try { await feature.refresh(); } finally { setRefreshing(false); }
  };
  return <Screen refreshing={refreshing} onRefresh={() => void refresh()}>
    <View style={skin.spread}><Copy variant="hero">协商</Copy>
      {feature.members.length > 0 && <MemberStack members={feature.members} />}</View>
    {overview && <Copy tone="muted">{overview.activity.title}</Copy>}
    {(feature.error || lastError) && <Banner>{feature.error || lastError}</Banner>}
    {!feature.activityId ? <Notice icon="people-outline" title="先选择一场活动" actionLabel="返回首页" action={() => router.navigate('/')} />
      : !consensus ? <Notice icon="cloud-download-outline" title="协商详情尚未载入" action={() => void refresh()} />
      : <>
        <Copy variant="heading">冲突与投票</Copy>
        {voteCards.length ? voteCards.map((props) => <ConflictVoteCard key={props.conflict.id} {...props}
          submitting={feature.submittingVoteGroupId !== null} />) :
          <Notice icon="list-outline" title="暂无需要表决的冲突" detail="发起协同问答后，成员的分歧会出现在这里。"
            actionLabel="前往群聊" action={() => router.navigate('/group')} />}
        <View style={skin.spread}><Copy variant="heading">折中提案</Copy>
          <IconButton label="发起提案" icon="add" disabled={!canCreateProposal} onPress={() => setCreating(true)} /></View>
        {overview && !canCreateProposal && <Banner tone="amber">
          {commitErrorReason
            ? '当前版本不可读（' + commitErrorReason + '），暂不允许基于当前版本发起提案。'
            : '当前版本不可读，暂不允许基于当前版本发起提案，请先切换至可用方案。'}
        </Banner>}
        {feature.pendingProposals.length ? feature.pendingProposals.map((item) => <Card key={item.id}>
          <Copy variant="small" tone={item.status === 'merged' ? 'teal' : item.status === 'pending' ? 'amber' : 'muted'}>{statuses[item.status]}</Copy>
          <Copy variant="title">{item.title}</Copy><Copy tone="muted" lines={2}>{item.summary}</Copy>
          <Copy variant="small" tone="muted">{item.approverIds.length} / {item.requiredMemberIds.length} 已确认</Copy>
          <Button label="查看提案" kind="secondary" onPress={() => setSelected(item.id)} />
        </Card>) : <Copy tone="muted">当前没有提案。</Copy>}
      </>}
    {proposal && <Sheet title={proposal.title} visible onClose={() => setSelected(null)}>
      <Copy>{proposal.summary}</Copy>
      <Copy variant="small" tone="muted">{statuses[proposal.status]} · {proposal.targetBranch ?? '历史提案'}</Copy>
      {proposal.proposedPatch.budgetCap !== undefined && <Copy>拟调整上限为 {yuan(proposal.proposedPatch.budgetCap)} / 人</Copy>}
      {proposal.proposedPatch.customNotes?.map((note, index) => <Copy key={index}>{note}</Copy>)}
      {feature.members.filter((m) => proposal.requiredMemberIds.includes(m.userId)).map((m) =>
        <View style={skin.spread} key={m.userId}><Copy>{m.nickname}</Copy>
          <Copy variant="small" tone={proposal.approverIds.includes(m.userId) ? 'teal' : 'muted'}>
            {proposal.approverIds.includes(m.userId) ? '已同意' : proposal.rejectedIds.includes(m.userId) ? '不同意' : '待表态'}
          </Copy></View>)}
      {feature.error && <Banner>{feature.error}</Banner>}
      {proposal.status === 'pending' && user && proposal.requiredMemberIds.includes(user.id) && <>
        <Button label={proposal.approverIds.includes(user.id) ? '你已同意' : '同意提案'}
          disabled={proposal.approverIds.includes(user.id)} loading={feature.submittingProposalId === proposal.id}
          onPress={() => void feature.respondProposal(proposal.id, 'approve')} />
        <Button label="不同意" kind="secondary" disabled={feature.submittingProposalId !== null}
          onPress={() => void feature.respondProposal(proposal.id, 'reject')} />
      </>}
    </Sheet>}
    {creating && activeCommit && <CreateProposal onClose={() => setCreating(false)} create={feature.createProposal}
      error={feature.error} notes={activeCommit.snapshot.customNotes} />}
  </Screen>;
}

function CreateProposal({ create, onClose, notes, error }: {
  create: (input: Pick<PendingProposal, 'title' | 'summary'> & { snapshotPatch: PlanSnapshotPatch }) => Promise<boolean>;
  onClose: () => void; notes: readonly string[]; error: string | null;
}) {
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [budget, setBudget] = useState('');
  const [note, setNote] = useState('');
  const [validError, setValidError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!title.trim() || !summary.trim() || (!budget.trim() && !note.trim())) {
      setValidError('请填写标题、说明，并至少提出一项变更。');
      return;
    }
    const cap = Number(budget);
    if (budget.trim() && (!Number.isFinite(cap) || cap < 0)) {
      setValidError('请输入有效的人均预算上限。');
      return;
    }
    setValidError('');
    const snapshotPatch: PlanSnapshotPatch = {};
    if (budget.trim()) snapshotPatch.budgetCap = cap;
    if (note.trim()) snapshotPatch.customNotes = [...notes, note.trim()];
    setBusy(true);
    try { if (await create({ title, summary, snapshotPatch })) onClose(); }
    finally { setBusy(false); }
  };
  return <Sheet title="发起提案" visible onClose={busy ? () => undefined : onClose}>
    <Field label="提案标题" value={title} onChangeText={setTitle} maxLength={80} />
    <Field label="变更说明" value={summary} onChangeText={setSummary} multiline maxLength={400} />
    <Field label="人均预算上限（选填）" value={budget} onChangeText={setBudget} keyboardType="decimal-pad" />
    <Field label="添加行程备注（选填）" value={note} onChangeText={setNote} multiline />
    {(validError || error) && <Banner>{validError || error}</Banner>}
    <Button label="发送给成员确认" onPress={() => void submit()} loading={busy} />
  </Sheet>;
}
