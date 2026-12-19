import { Redirect, Tabs } from 'expo-router';
import { useAppStore } from '../../src/services';
import { FloatingTabBar } from '../../src/design-system/FloatingTabBar';
import { Notice, Screen, type IconName } from '../../src/design-system/primitives';
import { color } from '../../src/design-system/theme';

const tabs = {
  index: { label: '首页', icon: 'home-outline' },
  plan: { label: '行程', icon: 'map-outline' },
  group: { label: '群聊', icon: 'chatbubble-ellipses-outline' },
  agree: { label: '协商', icon: 'people-outline' },
  mine: { label: '我的', icon: 'person-circle-outline' },
} satisfies Record<string, { label: string; icon: IconName }>;

export default function MainLayout() {
  const auth = useAppStore((s) => s.authStatus);
  const unread = useAppStore((s) => s.unreadGroupCount);
  const agreeUnread = useAppStore((s) => s.unreadAgreeCount);
  if (auth === 'loading') return <Screen noDock><Notice icon="hourglass-outline" title="正在恢复会话" /></Screen>;
  if (auth !== 'authenticated') return <Redirect href="/sign-in" />;
  return <Tabs screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: color.canvas } }} tabBar={({ state, navigation }) =>
    <FloatingTabBar items={state.routes.flatMap((route, index) => {
      const tab = tabs[route.name as keyof typeof tabs];
      if (!tab) return [];
      const selected = state.index === index;
      return [{ key: route.key, ...tab, selected, badge: route.name === 'group' ? unread : route.name === 'agree' ? agreeUnread : 0,
        onPress: () => {
          const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!selected && !event.defaultPrevented) navigation.navigate(route.name, route.params);
        },
        onLongPress: () => { navigation.emit({ type: 'tabLongPress', target: route.key }); },
      }];
    })} />
  }>
    {Object.entries(tabs).map(([name, { label }]) => <Tabs.Screen key={name} name={name} options={{ title: label }} />)}
  </Tabs>;
}
