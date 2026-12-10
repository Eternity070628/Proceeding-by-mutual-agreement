import Constants from 'expo-constants';

const DEFAULT_API_ORIGIN = 'http://localhost:4000';

/**
 * Resolves the backend origin from Expo public environment variables or app config extra.
 */
export function getServerOrigin(): string {
  const envUrl =
    typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_API_URL?.trim() : undefined;
  const extraUrl =
    typeof Constants.expoConfig?.extra?.apiUrl === 'string'
      ? Constants.expoConfig.extra.apiUrl.trim()
      : undefined;

  const raw = envUrl || extraUrl || DEFAULT_API_ORIGIN;
  return raw.replace(/\/+$/, '');
}

export function getApiBaseUrl(): string {
  return `${getServerOrigin()}/api/v1`;
}

export function getWsEndpointUrl(token: string, activityId: string, sinceSeq: number): string {
  const origin = getServerOrigin();
  const wsOrigin = origin.startsWith('https://')
    ? origin.replace(/^https:\/\//, 'wss://')
    : origin.replace(/^http:\/\//, 'ws://');

  const query = new URLSearchParams({
    token,
    activityId,
    sinceSeq: String(Math.max(0, Math.floor(sinceSeq))),
  });
  return `${wsOrigin}/ws?${query.toString()}`;
}
