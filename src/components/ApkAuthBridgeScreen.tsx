import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, LogIn, ShieldCheck } from 'lucide-react';
import {
  buildApkAuthDeepLink,
  buildApkAuthIntentLink,
  encodeApkAuthSyncCode,
  markApkAuthSession,
} from '../game/apkAuthBridge';
import {
  consumeGoogleRedirectCredential,
  formatFirebaseAuthError,
  signInWithGoogleAccountWithTokens,
} from '../firebase';

export const ApkAuthBridgeScreen: React.FC = () => {
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [email, setEmail] = useState<string>('');
  const [deepLink, setDeepLink] = useState<string>('');
  const [syncCode, setSyncCode] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const checkedRedirectRef = useRef(false);

  const finalizeSuccess = (
    userEmail: string,
    idToken: string,
    accessToken: string
  ) => {
    const link = buildApkAuthDeepLink({ idToken, accessToken });
    const intentLink = buildApkAuthIntentLink({ idToken, accessToken });
    const code = encodeApkAuthSyncCode({ idToken, accessToken });
    const isAndroid =
      typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
    markApkAuthSession(false);
    setEmail(userEmail);
    setDeepLink(isAndroid ? intentLink : link);
    setSyncCode(code);
    setStatus('success');
    // Immediately return control to the installed Brain Faster Android APK
    try {
      window.location.href = isAndroid ? intentLink : link;
    } catch {
      // User can tap the button below if browser blocks auto-redirect
    }
  };

  useEffect(() => {
    if (checkedRedirectRef.current) return;
    checkedRedirectRef.current = true;
    setStatus('loading');
    void consumeGoogleRedirectCredential()
      .then((res) => {
        if (!res) {
          setStatus('idle');
          return;
        }
        if (!res.idToken && !res.accessToken) {
          setStatus('error');
          setErrorMessage('Google sign-in completed, but no sync token was returned. Please try again.');
          return;
        }
        finalizeSuccess(res.user.email || '', res.idToken, res.accessToken);
      })
      .catch((err) => {
        const formatted = formatFirebaseAuthError(err);
        setStatus('error');
        setErrorMessage(formatted.userMessage || 'Could not complete Google sign-in.');
      });
  }, []);

  const handleContinueWithGoogle = async () => {
    setStatus('loading');
    setErrorMessage(null);
    markApkAuthSession(true);
    try {
      const res = await signInWithGoogleAccountWithTokens();
      if (res.method === 'redirect') {
        return;
      }
      if (!res.idToken && !res.accessToken) {
        setStatus('error');
        setErrorMessage('Google did not return a sign-in token. Please try again.');
        return;
      }
      finalizeSuccess(res.user?.email || '', res.idToken, res.accessToken);
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      if (!formatted.userMessage) {
        setStatus('idle');
        return;
      }
      setStatus('error');
      setErrorMessage(formatted.userMessage);
    }
  };

  const handleCopyCode = async () => {
    if (!syncCode) return;
    try {
      await navigator.clipboard.writeText(syncCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // Ignore clipboard denials
    }
  };

  return (
    <main className="min-h-[100dvh] w-full bg-[#f6eedb] text-[#3f3122] flex items-center justify-center p-5">
      <section className="w-full max-w-sm bg-[#fbf6ea] border border-[#e0d2b8] rounded-3xl p-6 shadow-xl text-center space-y-5">
        <div className="mx-auto w-16 h-16 rounded-2xl overflow-hidden shadow-md border border-[#e0d2b8] bg-white">
          <img
            src="/assets/aistudio/Screenshot_2026-11-22-21-38-19-356_com.oakever.arrows-edit_1f740b0e.jpg"
            alt="Brain Faster"
            className="w-full h-full object-cover"
          />
        </div>

        <div className="space-y-1.5">
          <h1 className="text-xl font-black tracking-tight">
            Connect Brain Faster
          </h1>
          <p className="text-xs font-medium text-[#7c6951] leading-relaxed">
            {status === 'success'
              ? `Signed in${email ? ` as ${email}` : ''}. Returning you to the app to sync automatically.`
              : 'Sign in with Google here to link your email to the Brain Faster Android app for offline play and automatic cloud sync.'}
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="text-xs font-bold text-rose-800 bg-rose-50 border border-rose-200 rounded-xl p-3 text-left leading-relaxed"
          >
            {errorMessage}
          </div>
        )}

        {status === 'success' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-center gap-2 text-emerald-700 font-extrabold text-sm">
              <CheckCircle2 className="w-5 h-5" />
              <span>Account Verified</span>
            </div>

            <a
              href={deepLink}
              className="w-full py-3.5 px-4 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-sm shadow-md flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Return to Brain Faster App</span>
            </a>

            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="w-full py-2.5 px-4 rounded-2xl bg-[#efe4ce] hover:bg-[#e5d5b7] text-[#3f3122] font-bold text-xs flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              {copied ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Sync Code Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Sync Code (Backup)</span>
                </>
              )}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={status === 'loading'}
            onClick={() => void handleContinueWithGoogle()}
            className="w-full py-3.5 px-4 rounded-2xl bg-[#18181b] hover:bg-[#27272a] disabled:opacity-60 text-white font-extrabold text-sm shadow-lg flex items-center justify-center gap-2.5 active:scale-95 transition-all"
          >
            <LogIn className="w-4 h-4" />
            <span>{status === 'loading' ? 'Connecting...' : 'Continue with Google'}</span>
          </button>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-[#8c7a64]">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
          <span>Secure Google Sign-In &bull; Habib Gaming</span>
        </div>
      </section>
    </main>
  );
};
