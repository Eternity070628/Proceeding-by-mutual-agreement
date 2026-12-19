import { useState } from 'react';
import { Redirect } from 'expo-router';
import { View } from 'react-native';
import { useAuthFeature } from '../src/features/auth-friends';
import { Banner, Button, Card, Copy, Field, Notice, Screen } from '../src/design-system/primitives';
import { skin } from '../src/design-system/theme';

export default function SignIn() {
  const auth = useAuthFeature();
  const [registering, setRegistering] = useState(false);
  const [account, setAccount] = useState('');
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  if (auth.authStatus === 'authenticated') return <Redirect href="/" />;
  if (auth.authStatus === 'loading' && !auth.submitting) {
    return <Screen noDock><Notice icon="hourglass-outline" title="正在恢复会话" /></Screen>;
  }
  const submit = () => { void (registering ? auth.register(account, password, nickname) : auth.login(account, password)); };
  return <Screen noDock>
    <View style={skin.fine}><Copy variant="small" tone="primary">合意成行</Copy>
      <Copy variant="hero">{registering ? '创建账号' : '登录'}</Copy></View>
    <Card>
      <Field label="手机号或邮箱" value={account} onChangeText={setAccount} autoCapitalize="none" autoCorrect={false}
        autoComplete="username" error={auth.fieldErrors.account} />
      {registering && <Field label="昵称" value={nickname} onChangeText={setNickname} error={auth.fieldErrors.nickname} />}
      <Field label="密码" value={password} onChangeText={setPassword} secureTextEntry
        autoComplete={registering ? 'new-password' : 'current-password'} error={auth.fieldErrors.password}
        onSubmitEditing={submit} />
      {auth.formError && <Banner>{auth.formError}</Banner>}
      <Button label={registering ? '注册' : '登录'} onPress={submit} loading={auth.submitting} />
    </Card>
    <Button label={registering ? '已有账号，去登录' : '没有账号，去注册'} kind="plain" disabled={auth.submitting}
      onPress={() => { auth.clearErrors(); setRegistering(!registering); }} />
  </Screen>;
}
