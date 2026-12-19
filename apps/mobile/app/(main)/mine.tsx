import { useState } from 'react';
import { useAuthFeature } from '../../src/features/auth-friends';
import { Button, Card, ConfirmSheet, Copy, Screen } from '../../src/design-system/primitives';

export default function Mine() {
  const auth = useAuthFeature();
  const [confirm, setConfirm] = useState(false);
  return <Screen>
    <Copy variant="hero">我的</Copy>
    <Card><Copy variant="heading">{auth.user?.nickname}</Copy></Card>
    <Button label="退出登录" kind="secondary" onPress={() => setConfirm(true)} />
    <ConfirmSheet visible={confirm} title="退出登录？" description="此设备将退出当前账号。"
      confirmLabel="退出登录" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void auth.logout(); }} />
  </Screen>;
}
