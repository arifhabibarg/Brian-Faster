export interface NativeGoogleSignInResult {
  credential?: {
    idToken?: string | null;
    accessToken?: string | null;
  } | null;
  user?: {
    email?: string | null;
    displayName?: string | null;
    photoUrl?: string | null;
  } | null;
}

export interface NativeFirebaseAuthPlugin {
  signInWithGoogle: (options?: {
    useCredentialManager?: boolean;
    skipNativeAuth?: boolean;
  }) => Promise<NativeGoogleSignInResult>;
  signOut?: () => Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    FirebaseAuthentication?: NativeFirebaseAuthPlugin;
  };
}

function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { Capacitor?: CapacitorGlobal };
  return win.Capacitor ?? null;
}

/**
 * Returns true when running inside the Capacitor Android/iOS APK WebView.
 */
export function isCapacitorNative(): boolean {
  const cap = getCapacitor();
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') {
    try {
      return cap.isNativePlatform();
    } catch {
      return false;
    }
  }
  const platform = typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'web';
  return platform === 'android' || platform === 'ios';
}

export function getNativeFirebaseAuthPlugin(): NativeFirebaseAuthPlugin | null {
  const cap = getCapacitor();
  const plugin = cap?.Plugins?.FirebaseAuthentication;
  if (plugin && typeof plugin.signInWithGoogle === 'function') {
    return plugin;
  }
  return null;
}

export async function signOutNativeGoogle(): Promise<void> {
  const plugin = getNativeFirebaseAuthPlugin();
  if (plugin && typeof plugin.signOut === 'function') {
    try {
      await plugin.signOut();
    } catch {
      // Ignore native sign-out errors when already signed out
    }
  }
}
