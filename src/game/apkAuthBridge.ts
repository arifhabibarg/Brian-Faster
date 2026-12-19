export const APK_AUTH_SCHEME = 'brainfaster';
export const APK_AUTH_HOST = 'auth';
export const APK_ANDROID_PACKAGE = 'com.habibgaming.brainfaster';
export const APK_AUTH_BRIDGE_URL = 'https://brain-faster.ai.studio/?apkAuth=1';
const APK_AUTH_SESSION_KEY = 'amazego_apk_auth_active';

export interface ApkAuthTokens {
  idToken: string;
  accessToken: string;
}

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
    }
  ).Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') {
    try {
      return Boolean(cap.isNativePlatform());
    } catch {
      return false;
    }
  }
  if (typeof cap.getPlatform === 'function') {
    const platform = cap.getPlatform();
    return platform === 'android' || platform === 'ios';
  }
  return false;
}

export function isApkAuthMode(): boolean {
  if (typeof window === 'undefined' || isCapacitorNative()) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('apkAuth') === '1') {
      sessionStorage.setItem(APK_AUTH_SESSION_KEY, '1');
      return true;
    }
    return sessionStorage.getItem(APK_AUTH_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function markApkAuthSession(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (active) {
      sessionStorage.setItem(APK_AUTH_SESSION_KEY, '1');
    } else {
      sessionStorage.removeItem(APK_AUTH_SESSION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function buildApkAuthDeepLink(tokens: {
  idToken?: string | null;
  accessToken?: string | null;
}): string {
  const params = new URLSearchParams();
  const idToken = (tokens.idToken || '').trim();
  const accessToken = (tokens.accessToken || '').trim();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  return `${APK_AUTH_SCHEME}://${APK_AUTH_HOST}#${params.toString()}`;
}

export function buildApkAuthIntentLink(tokens: {
  idToken?: string | null;
  accessToken?: string | null;
}): string {
  const params = new URLSearchParams();
  const idToken = (tokens.idToken || '').trim();
  const accessToken = (tokens.accessToken || '').trim();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  return `intent://${APK_AUTH_HOST}?${params.toString()}#Intent;scheme=${APK_AUTH_SCHEME};package=${APK_ANDROID_PACKAGE};end`;
}

export function encodeApkAuthSyncCode(tokens: {
  idToken?: string | null;
  accessToken?: string | null;
}): string {
  return buildApkAuthDeepLink(tokens);
}

export function parseApkAuthTokensFromInput(rawInput: string | null | undefined): ApkAuthTokens | null {
  const raw = (rawInput || '').trim();
  if (!raw || raw.length > 16000) return null;

  let paramSource = '';

  const lower = raw.toLowerCase();
  if (lower.startsWith(`${APK_AUTH_SCHEME}://`) || lower.startsWith('intent://')) {
    const hashIdx = raw.indexOf('#');
    const queryIdx = raw.indexOf('?');
    if (queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx)) {
      paramSource = hashIdx >= 0 ? raw.slice(queryIdx + 1, hashIdx) : raw.slice(queryIdx + 1);
    } else if (hashIdx >= 0) {
      paramSource = raw.slice(hashIdx + 1);
    } else {
      return null;
    }
  } else if (raw.includes('id_token=') || raw.includes('access_token=')) {
    const stripped = raw.startsWith('#') || raw.startsWith('?') ? raw.slice(1) : raw;
    const hashIdx = stripped.indexOf('#');
    paramSource = hashIdx >= 0 ? stripped.slice(hashIdx + 1) : stripped;
  } else {
    return null;
  }

  try {
    const params = new URLSearchParams(paramSource);
    const idToken = (params.get('id_token') || '').trim();
    const accessToken = (params.get('access_token') || '').trim();
    if (!idToken && !accessToken) return null;
    return { idToken, accessToken };
  } catch {
    return null;
  }
}
