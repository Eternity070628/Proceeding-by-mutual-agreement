import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import type { IntakeQuestion } from '@agree-then-go/domain';
import { useGroupChatFeature } from '../../src/features/collab-todo';
import { Banner, Button, Card, Copy, Field, Notice, Screen } from '../../src/design-system/primitives';
import { MemberStack } from '../../src/design-system/PlanningCards';
import { skin } from '../../src/design-system/theme';

export default function Group() {
  const router = useRouter();
  const group = useGroupChatFeature();
  const [message, setMessage] = useState('');
  const [starting, setStarting] = useState(false);
  const markRead = group.markAsRead;
  useFocusEffect(useCallback(() => { if (group.unreadCount > 0) markRead(); }, [group.unreadCount, markRead]));
  const intake = group.groupIntake;
  const next = intake?.status === 'active' ? intake.questions.find(({ pendingUserIds }) =>
    group.currentUserId && pendingUserIds.includes(group.currentUserId))?.question : undefined;
  return <Screen onRefresh={() => void group.refresh()}>
    <View style={skin.spread}><Copy variant="hero">群聊</Copy><MemberStack members={group.members} /></View>
    {!group.activityId ? <Notice icon="chatbubbles-outline" title="先选择一场活动" actionLabel="返回首页" action={() => router.navigate('/')} /> : <>
      {!group.intakeError && group.error && <Banner>{group.error}</Banner>}
      <Card><Copy variant="title">协同问答</Copy>
        {group.intakeError && <Banner>{group.intakeError}</Banner>}
        {next && intake ? <Question key={intake.id + '/' + next.key} question={next} busy={group.submittingQuestionKey !== null}
          answer={(choices, text) => group.submitIntakeAnswer(next.key, choices, text)} />
          : intake?.status === 'active' ? <Copy tone="muted">你的问答已完成，等待其他成员。</Copy>
          : <><Copy tone="muted">{intake?.status === 'completed' ? '本轮问答已完成。' : '收集成员的时间、预算和偏好。'}</Copy>
            {intake?.status === 'completed' && <Button label="查看协商结果" kind="secondary" onPress={() => router.navigate('/agree')} />}
            <Button label="发起协同问答" loading={starting} onPress={() => {
              setStarting(true);
              void group.startGroupIntake().finally(() => setStarting(false));
            }} /></>}
      </Card>
      {group.messages.length ? group.messages.map((item) => <Card key={item.id}>
        <Copy variant="small" tone="muted">{item.senderName}</Copy><Copy>{item.content}</Copy>
      </Card>) : <Copy tone="muted">还没有群消息。</Copy>}
      <Card><Field label="群消息" value={message} onChangeText={setMessage} multiline maxLength={2000} />
        <Button label="发送" disabled={!message.trim()} loading={group.sendingMessage}
          onPress={() => void group.sendMessage(message).then((sent) => { if (sent) setMessage(''); })} /></Card>
    </>}
  </Screen>;
}

function Question({ question, answer, busy }: {
  question: IntakeQuestion; answer: (choices: string[], note: string) => Promise<boolean>; busy: boolean;
}) {
  const [options, setOptions] = useState<string[]>([]);
  const [text, setText] = useState('');
  return <View style={skin.stack}><Copy>{question.prompt}</Copy>
    {question.options.map((option) => <Button key={option} label={option}
      icon={options.includes(option) ? 'checkmark-circle' : 'ellipse-outline'}
      kind={options.includes(option) ? 'primary' : 'secondary'}
      onPress={() => setOptions((prior) => prior.includes(option) ? prior.filter((item) => item !== option)
        : question.multiSelect ? [...prior, option] : [option])} />)}
    {question.allowCustomText && <Field label="补充说明" value={text} onChangeText={setText} />}
    <Button label="提交答案" disabled={!options.length && !text.trim()} loading={busy} onPress={() => void answer(options, text)} />
  </View>;
}
