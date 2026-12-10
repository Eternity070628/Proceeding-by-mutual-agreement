import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const AUTH_TOKEN_KEY = 'agree_then_go_auth_token';
let memoryFallbackToken: string | null = null;

/**
 * Persists JWT access token using expo-secure-store on native devices
 * and safe localStorage/memory fallback on Web.
 */
export const tokenStorage = {
  async getToken(): Promise<string | null> {
    if (Platform.OS === 'web') {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          return window.localStorage.getItem(AUTH_TOKEN_KEY);
        }
      } catch {
        return memoryFallbackToken;
      }
      return memoryFallbackToken;
    }

    try {
      return await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
    } catch {
      return memoryFallbackToken;
    }
  },

  async setToken(token: string): Promise<void> {
    memoryFallbackToken = token;
    if (Platform.OS === 'web') {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(AUTH_TOKEN_KEY, token);
        }
      } catch {
        // Memory fallback already set
      }
      return;
    }

    try {
      await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
    } catch {
      // Memory fallback already set
    }
  },

  async clearToken(): Promise<void> {
    memoryFallbackToken = null;
    if (Platform.OS === 'web') {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(AUTH_TOKEN_KEY);
        }
      } catch {
        // Ignore
      }
      return;
    }

    try {
      await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
    } catch {
      // Ignore
    }
  },
};
