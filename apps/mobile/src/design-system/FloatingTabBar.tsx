import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Glass } from './Glass';
import { Copy, Glyph, type IconName } from './primitives';
import { color, metrics, radius, space } from './theme';

export interface DockItem {
  key: string; label: string; icon: IconName; selected: boolean;
  badge?: number; onPress: (event: GestureResponderEvent) => void; onLongPress: () => void;
}

export function FloatingTabBar({ items }: { items: DockItem[] }) {
  const safe = useSafeAreaInsets();
  return <View pointerEvents="box-none" style={[styles.position, { bottom: Math.max(safe.bottom, space.sm) }]} accessibilityRole="tablist">
    <Glass style={styles.width}>
      <View style={styles.row}>
        {items.map((item) => <Pressable key={item.key} accessibilityRole="tab"
          accessibilityLabel={item.badge ? item.label + '，' + item.badge + ' 条未读' : item.label}
          accessibilityState={{ selected: item.selected }} onPress={item.onPress} onLongPress={item.onLongPress}
          style={({ pressed }) => [styles.tab, item.selected && styles.selected, pressed && styles.pressed]}>
          <Glyph name={item.icon} size={22} tone={item.selected ? 'primary' : 'muted'} />
          <Copy variant="small" tone={item.selected ? 'primary' : 'muted'}>{item.label}</Copy>
          {!!item.badge && <View style={styles.badge} />}
        </Pressable>)}
      </View>
    </Glass>
  </View>;
}

const styles = StyleSheet.create({
  position: { position: 'absolute', left: space.lg, right: space.lg, alignItems: 'center' },
  width: { width: '100%', maxWidth: metrics.contentWidth },
  row: { padding: 5, minHeight: metrics.dockHeight - 2, flexDirection: 'row', alignItems: 'stretch' },
  tab: { minHeight: metrics.minTarget, flex: 1, gap: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.card },
  selected: { backgroundColor: color.primarySoft },
  pressed: { opacity: 0.7 },
  badge: { position: 'absolute', width: 7, height: 7, top: 7, right: '25%', borderRadius: radius.pill, backgroundColor: color.primary },
});
