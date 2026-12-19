import { useCallback, useState } from 'react';
import type { UserProfile } from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';
import { validateLoginForm, validateRegisterForm } from './validation';

export interface AuthFeatureState {
  authStatus: 'loading' | 'unauthenticated' | 'authenticated';
  user: UserProfile | null;
  submitting: boolean;
  fieldErrors: Record<string, string>;
  formError: string | null;
  bootstrapSession: () => Promise<void>;
  login: (account: string, password: string) => Promise<boolean>;
  register: (account: string, password: string, nickname: string) => Promise<boolean>;
  logout: () => Promise<void>;
  clearErrors: () => void;
}

export function useAuthFeature(): AuthFeatureState {
  const authStatus = useAppStore((s) => s.authStatus);
  const user = useAppStore((s) => s.user);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const clearErrors = useCallback(() => {
    setFieldErrors({});
    setFormError(null);
  }, []);

  const bootstrapSession = useCallback(async () => {
    setFormError(null);
    await appStore.bootstrapSession();
    const state = appStore.getState();
    if (state.authStatus === 'unauthenticated') setFormError(state.lastError);
  }, []);

  const login = useCallback(async (account: string, password: string): Promise<boolean> => {
    const check = validateLoginForm(account, password);
    if (!check.valid) {
      setFieldErrors(check.errors);
      setFormError(null);
      return false;
    }

    setSubmitting(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const res = await apiClient.login({ account: account.trim(), password });
      await appStore.setAuthenticatedSession(res.token, res.user);
      return true;
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.field) {
          setFieldErrors({ [error.field]: error.message });
        } else {
          setFormError(error.message);
        }
      } else {
        setFormError('登录失败，请稍后重试');
      }
      return false;
    } finally {
      setSubmitting(false);
    }
  }, []);

  const register = useCallback(
    async (account: string, password: string, nickname: string): Promise<boolean> => {
      const check = validateRegisterForm(account, password, nickname);
      if (!check.valid) {
        setFieldErrors(check.errors);
        setFormError(null);
        return false;
      }

      setSubmitting(true);
      setFieldErrors({});
      setFormError(null);
      try {
        const res = await apiClient.register({
          account: account.trim(),
          password,
          nickname: nickname.trim(),
        });
        await appStore.setAuthenticatedSession(res.token, res.user);
        return true;
      } catch (error) {
        if (error instanceof ApiClientError) {
          if (error.field) {
            setFieldErrors({ [error.field]: error.message });
          } else {
            setFormError(error.message);
          }
        } else {
          setFormError('注册失败，请稍后重试');
        }
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    await appStore.logout();
  }, []);

  return {
    authStatus,
    user,
    submitting,
    fieldErrors,
    formError,
    bootstrapSession,
    login,
    register,
    logout,
    clearErrors,
  };
}
