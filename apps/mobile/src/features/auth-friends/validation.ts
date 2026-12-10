const PHONE_REGEX = /^\+?\d{7,15}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface FieldValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export function validateAccountInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '请输入手机号或邮箱';
  }
  if (EMAIL_REGEX.test(trimmed)) {
    return null;
  }
  const compact = trimmed.replace(/[\s-]/g, '');
  if (PHONE_REGEX.test(compact)) {
    return null;
  }
  return '请输入有效的手机号或邮箱地址';
}

export function validateLoginForm(account: string, password: string): FieldValidationResult {
  const errors: Record<string, string> = {};
  const accountErr = validateAccountInput(account);
  if (accountErr) {
    errors.account = accountErr;
  }
  if (!password) {
    errors.password = '请输入登录密码';
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

export function validateRegisterForm(
  account: string,
  password: string,
  nickname: string,
): FieldValidationResult {
  const errors: Record<string, string> = {};
  const accountErr = validateAccountInput(account);
  if (accountErr) {
    errors.account = accountErr;
  }
  if (password.length < 6) {
    errors.password = '密码长度至少需要 6 位';
  }
  const trimmedNick = nickname.trim();
  if (!trimmedNick) {
    errors.nickname = '请输入你在活动中的昵称';
  } else if (trimmedNick.length > 24) {
    errors.nickname = '昵称不能超过 24 个字符';
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Extracts a normalized invite code from either raw code input or a pasted invite message/link.
 */
export function parseInviteCodeInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const linkMatch = trimmed.match(/[?&](?:code|inviteCode)=([A-Za-z0-9-]{4,20})/i);
  if (linkMatch && linkMatch[1]) {
    return linkMatch[1].toUpperCase();
  }
  const codeMatch = trimmed.match(/\b(ATG-[A-Z0-9]{6})\b/i);
  if (codeMatch && codeMatch[1]) {
    return codeMatch[1].toUpperCase();
  }
  if (/^[A-Za-z0-9-]{4,20}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return null;
}
