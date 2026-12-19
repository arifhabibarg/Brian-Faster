import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signInWithCredential,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  signOut,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  AdminPlayerRow,
  CompletedLevelsMap,
  GlobalLeaderboardRow,
  LevelCompletionRecord,
  LevelSpeedRecordRow,
  addPendingSyncId,
  computeHighestUnlockedLevel,
  getRankTier,
  isAdminEmail,
  parsePendingSyncIds,
  removePendingSyncIds,
  resolveAuthCompletedMerge,
  sortAdminPlayers,
  sortGlobalLeaderboard,
  sortLevelRecords,
} from './game/playerProgression';
import { APK_AUTH_BRIDGE_URL } from './game/apkAuthBridge';

const STORAGE_KEY_COMPLETED = 'amazego_completed_levels';
const STORAGE_KEY_LAST_UID = 'amazego_last_uid';
const STORAGE_KEY_CACHED_PROFILE = 'amazego_cached_profile';
const STORAGE_KEY_PENDING_SYNC = 'amazego_pending_sync';

const app = initializeApp(firebaseConfig);
let firestoreInstance: Firestore;
try {
  firestoreInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  firestoreInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db: Firestore = firestoreInstance;
export const auth = getAuth(app);
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Ignore if browser storage restricts persistence
});

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Required startup connection check per Firebase Integration guidelines (skipped while offline)
async function testConnection() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (client offline).');
    }
  }
}
void testConnection();

export function isNetworkOfflineError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '').toLowerCase()
      : '';
  return (
    code === 'unavailable' ||
    code === 'auth/network-request-failed' ||
    msg.includes('client is offline') ||
    msg.includes('unavailable') ||
    msg.includes('failed to fetch') ||
    msg.includes('network')
  );
}

export function saveCachedProfile(profile: PlayerCloudProfile): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_CACHED_PROFILE, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedProfile(expectedUid?: string | null): PlayerCloudProfile | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY_CACHED_PROFILE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PlayerCloudProfile>;
    if (!parsed || typeof parsed.uid !== 'string' || !parsed.uid) return null;
    if (expectedUid && parsed.uid !== expectedUid) return null;
    return {
      uid: parsed.uid,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      displayName: sanitizeDisplayName(parsed.displayName, parsed.email),
      photoUrl: sanitizePhotoUrl(parsed.photoUrl),
      highestUnlockedLevel: Math.max(1, Number(parsed.highestUnlockedLevel) || 1),
      completedCount: Math.max(0, Number(parsed.completedCount) || 0),
      totalStars: Math.max(0, Number(parsed.totalStars) || 0),
      totalTimeSeconds: Math.max(0, Number(parsed.totalTimeSeconds) || 0),
      unlimitedModeAllowed: Boolean(parsed.unlimitedModeAllowed),
    };
  } catch {
    return null;
  }
}

export function clearCachedProfile(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_CACHED_PROFILE);
    }
  } catch {
    // Ignore storage errors
  }
}

interface PendingSyncPayload {
  uid: string;
  levelIds: number[];
}

export function loadPendingSyncIds(uid: string): number[] {
  try {
    if (typeof localStorage === 'undefined' || !uid) return [];
    const raw = localStorage.getItem(STORAGE_KEY_PENDING_SYNC);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<PendingSyncPayload>;
    if (!parsed || parsed.uid !== uid) return [];
    return parsePendingSyncIds(parsed.levelIds);
  } catch {
    return [];
  }
}

function savePendingSyncIds(uid: string, levelIds: number[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!uid || levelIds.length === 0) {
      localStorage.removeItem(STORAGE_KEY_PENDING_SYNC);
      return;
    }
    const payload: PendingSyncPayload = {
      uid,
      levelIds: parsePendingSyncIds(levelIds),
    };
    localStorage.setItem(STORAGE_KEY_PENDING_SYNC, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

export function enqueuePendingSyncId(uid: string, levelId: number): number[] {
  const next = addPendingSyncId(loadPendingSyncIds(uid), levelId);
  savePendingSyncIds(uid, next);
  return next;
}

export function removeSyncedIdsFromQueue(uid: string, syncedIds: number[]): number[] {
  const next = removePendingSyncIds(loadPendingSyncIds(uid), syncedIds);
  savePendingSyncIds(uid, next);
  return next;
}

export function clearPendingSyncQueue(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_PENDING_SYNC);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface PlayerCloudProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string;
  highestUnlockedLevel: number;
  completedCount: number;
  totalStars: number;
  totalTimeSeconds: number;
  unlimitedModeAllowed: boolean;
}

export function sanitizeDisplayName(raw: string | null | undefined, email?: string | null): string {
  const cleaned = (raw || '').trim().slice(0, 50);
  if (cleaned.length >= 1) return cleaned;
  if (email) {
    const prefix = email.split('@')[0]?.trim().slice(0, 50);
    if (prefix) return prefix;
  }
  return 'Player';
}

export function sanitizePhotoUrl(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  if (trimmed.length > 80000) return '';
  return trimmed;
}

function summarizeCompleted(map: CompletedLevelsMap, isAdmin: boolean) {
  const keys = Object.keys(map);
  let completedCount = 0;
  let totalStars = 0;
  let totalTimeSeconds = 0;
  for (let i = 0; i < keys.length; i++) {
    const rec = map[Number(keys[i])];
    if (!rec) continue;
    completedCount++;
    totalStars += Math.min(3, Math.max(1, Math.floor(rec.stars || 1)));
    totalTimeSeconds += Math.max(0, Math.floor(rec.bestTimeSeconds || 0));
  }
  const highestUnlockedLevel = computeHighestUnlockedLevel(map, isAdmin);
  return {
    completedCount: Math.min(500, completedCount),
    totalStars: Math.min(1500, totalStars),
    totalTimeSeconds: Math.min(9000000, totalTimeSeconds),
    highestUnlockedLevel,
  };
}

export function isInsideIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function formatFirebaseAuthError(err: unknown): {
  code: string;
  userMessage: string | null;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  const host =
    typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { code, userMessage: null };
  }

  console.error('Google Auth Error:', code || 'unknown', msg);

  if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
    return {
      code: 'auth/unauthorized-domain',
      userMessage:
        host === 'localhost'
          ? 'Sign-in is not enabled for "localhost" yet. Add "localhost" in Firebase Console -> Authentication -> Settings -> Authorized domains. Offline play continues saving on this device.'
          : `This domain (${host}) is not authorized for sign-in yet. Add "${host}" in Firebase Console -> Authentication -> Settings -> Authorized domains.`,
    };
  }

  if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
    return {
      code: 'auth/popup-blocked',
      userMessage:
        'Browser blocked the sign-in popup. Allow popups or try the redirect sign-in option below.',
    };
  }

  if (code === 'auth/operation-not-allowed') {
    return {
      code,
      userMessage:
        'Google Sign-In is disabled in Firebase Console. Enable Google under Authentication -> Sign-in method.',
    };
  }

  if (code === 'auth/network-request-failed') {
    return {
      code,
      userMessage: 'No internet connection detected. Check your network and try again.',
    };
  }

  return {
    code: code || 'auth/unknown',
    userMessage: `Google sign-in could not be completed (${code || 'error'}). Please try again.`,
  };
}

export async function consumeGoogleRedirectResult(): Promise<User | null> {
  const result = await getRedirectResult(auth);
  return result?.user || null;
}

export async function consumeGoogleRedirectCredential(): Promise<{
  user: User;
  idToken: string;
  accessToken: string;
} | null> {
  const result = await getRedirectResult(auth);
  if (!result?.user) return null;
  const oauthCred = GoogleAuthProvider.credentialFromResult(result);
  return {
    user: result.user,
    idToken: oauthCred?.idToken || '',
    accessToken: oauthCred?.accessToken || '',
  };
}

export async function signInWithGoogleAccountWithTokens(): Promise<{
  user: User | null;
  idToken: string;
  accessToken: string;
  method: 'popup' | 'redirect';
}> {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    const oauthCred = GoogleAuthProvider.credentialFromResult(cred);
    return {
      user: cred.user,
      idToken: oauthCred?.idToken || '',
      accessToken: oauthCred?.accessToken || '',
      method: 'popup',
    };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      !isInsideIframe() &&
      (code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment')
    ) {
      await signInWithRedirect(auth, googleProvider);
      return { user: null, idToken: '', accessToken: '', method: 'redirect' };
    }
    throw err;
  }
}

export async function signInWithGoogleCredentialTokens(
  idToken?: string | null,
  accessToken?: string | null
): Promise<User> {
  const cleanId = (idToken || '').trim() || undefined;
  const cleanAccess = (accessToken || '').trim() || undefined;
  if (!cleanId && !cleanAccess) {
    throw new Error('Missing Google sign-in token.');
  }
  const credential = GoogleAuthProvider.credential(cleanId, cleanAccess);
  const cred = await signInWithCredential(auth, credential);
  return cred.user;
}

interface CapacitorBrowserPlugin {
  open?: (options: { url: string }) => Promise<void>;
  close?: () => Promise<void>;
}

function getCapacitorBrowserPlugin(): CapacitorBrowserPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (
    window as unknown as {
      Capacitor?: { Plugins?: { Browser?: CapacitorBrowserPlugin } };
    }
  ).Capacitor;
  return cap?.Plugins?.Browser || null;
}

export async function openApkAuthInBrowser(): Promise<void> {
  const browserPlugin = getCapacitorBrowserPlugin();
  if (browserPlugin?.open) {
    await browserPlugin.open({ url: APK_AUTH_BRIDGE_URL });
    return;
  }
  window.location.href = APK_AUTH_BRIDGE_URL;
}

export async function closeApkAuthBrowser(): Promise<void> {
  const browserPlugin = getCapacitorBrowserPlugin();
  if (browserPlugin?.close) {
    try {
      await browserPlugin.close();
    } catch {
      // Ignore if browser tab is already closed
    }
  }
}

export async function signInWithGoogleAccount(): Promise<{
  user: User | null;
  method: 'popup' | 'redirect';
}> {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return { user: cred.user, method: 'popup' };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    // Outside iframe (e.g. Chrome mobile, Netlify, PWA), fall back to redirect when popups are blocked
    if (
      !isInsideIframe() &&
      (code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment')
    ) {
      await signInWithRedirect(auth, googleProvider);
      return { user: null, method: 'redirect' };
    }
    throw err;
  }
}

export async function signInWithGoogleRedirectFallback(): Promise<void> {
  await signInWithRedirect(auth, googleProvider);
}

export async function signOutPlayer(): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_COMPLETED);
      localStorage.removeItem(STORAGE_KEY_LAST_UID);
    }
  } catch {
    // Ignore storage access errors
  }
  clearCachedProfile();
  clearPendingSyncQueue();
  await signOut(auth);
}

/**
 * Loads user's cloud profile and level history, merging any offline completions made before login.
 */
export async function syncPlayerOnAuth(
  user: User,
  localCompleted: CompletedLevelsMap
): Promise<{
  profile: PlayerCloudProfile;
  mergedCompleted: CompletedLevelsMap;
}> {
  const uid = user.uid;
  const userDocPath = `users/${uid}`;
  const historyPath = `users/${uid}/levelHistory`;
  const leaderboardPath = `leaderboard/${uid}`;
  const isAdmin = isAdminEmail(user.email);

  let existingUserData: Record<string, unknown> | null = null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      existingUserData = snap.data() as Record<string, unknown>;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userDocPath);
  }

  const cloudCompleted: CompletedLevelsMap = {};
  try {
    const histSnap = await getDocs(collection(db, 'users', uid, 'levelHistory'));
    histSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const lvlId = Number(d.levelId);
      if (lvlId >= 1 && lvlId <= 500) {
        cloudCompleted[lvlId] = {
          stars: Number(d.stars) || 1,
          bestMoves: Number(d.bestMoves) || 1,
          bestTimeSeconds: Number(d.bestTimeSeconds) || 0,
          minBumps: Number(d.minBumps) || 0,
        };
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, historyPath);
  }

  let previousUid: string | null = null;
  try {
    if (typeof localStorage !== 'undefined') {
      previousUid = localStorage.getItem(STORAGE_KEY_LAST_UID);
    }
  } catch {
    previousUid = null;
  }

  // Brand-new accounts or account switches always start cleanly from cloud state (Level 1 for new users)
  const { mergedCompleted, newlyMergedIds } = resolveAuthCompletedMerge({
    isNewCloudAccount: !existingUserData,
    previousUid,
    currentUid: uid,
    cloudCompleted,
    localCompleted,
  });

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_LAST_UID, uid);
    }
  } catch {
    // Ignore storage access errors
  }

  const displayName = sanitizeDisplayName(
    (existingUserData?.displayName as string) || user.displayName,
    user.email
  );
  const photoUrl = sanitizePhotoUrl(
    existingUserData?.photoUrl !== undefined
      ? (existingUserData.photoUrl as string)
      : user.photoURL
  );
  const email = (user.email || '').trim().slice(0, 150);
  const summary = summarizeCompleted(mergedCompleted, isAdmin);
  const tier = getRankTier(summary.completedCount);

  const unlimitedModeAllowed = isAdmin || Boolean(existingUserData?.unlimitedModeAllowed);

  if (!existingUserData) {
    try {
      await setDoc(doc(db, 'users', uid), {
        uid,
        email,
        displayName,
        photoUrl,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        unlimitedModeAllowed: isAdmin,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userDocPath);
    }
  } else {
    try {
      await updateDoc(doc(db, 'users', uid), {
        displayName,
        photoUrl,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userDocPath);
    }
  }

  // Upsert newly merged offline levels to levelHistory and public level records
  for (const lvlId of newlyMergedIds) {
    const rec = mergedCompleted[lvlId];
    if (!rec) continue;
    const histDocPath = `users/${uid}/levelHistory/${lvlId}`;
    const publicRecPath = `levels/${lvlId}/records/${uid}`;
    const safeTime = Math.min(86400, Math.max(0, Math.floor(rec.bestTimeSeconds || 0)));
    const safeStars = Math.min(3, Math.max(1, Math.floor(rec.stars || 1)));
    const safeMoves = Math.min(10000, Math.max(1, Math.floor(rec.bestMoves || 1)));
    const safeBumps = Math.min(1000, Math.max(0, Math.floor(rec.minBumps || 0)));

    try {
      await setDoc(doc(db, 'users', uid, 'levelHistory', String(lvlId)), {
        uid,
        levelId: lvlId,
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, histDocPath);
    }

    try {
      await setDoc(doc(db, 'levels', String(lvlId), 'records', uid), {
        uid,
        levelId: lvlId,
        displayName,
        photoUrl,
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, publicRecPath);
    }
  }

  // Sync public leaderboard summary (Zero PII)
  try {
    const lbRef = doc(db, 'leaderboard', uid);
    const lbSnap = await getDoc(lbRef);
    const lbPayload = {
      uid,
      displayName,
      photoUrl,
      completedCount: summary.completedCount,
      highestUnlockedLevel: summary.highestUnlockedLevel,
      totalStars: summary.totalStars,
      totalTimeSeconds: summary.totalTimeSeconds,
      tierIndex: tier.index,
      isPublic: true,
      updatedAt: serverTimestamp(),
    };
    if (!lbSnap.exists()) {
      await setDoc(lbRef, lbPayload);
    } else {
      await updateDoc(lbRef, {
        displayName,
        photoUrl,
        completedCount: summary.completedCount,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        tierIndex: tier.index,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, leaderboardPath);
  }

  return {
    profile: {
      uid,
      email,
      displayName,
      photoUrl,
      ...summary,
      unlimitedModeAllowed,
    },
    mergedCompleted,
  };
}

/**
 * Updates editable player name & avatar photo across private profile and public leaderboard.
 */
export async function updatePlayerProfileCloud(
  user: User,
  nextName: string,
  nextPhotoUrl: string,
  currentCompleted: CompletedLevelsMap
): Promise<{ displayName: string; photoUrl: string }> {
  const uid = user.uid;
  const displayName = sanitizeDisplayName(nextName, user.email);
  const photoUrl = sanitizePhotoUrl(nextPhotoUrl);
  const isAdmin = isAdminEmail(user.email);
  const summary = summarizeCompleted(currentCompleted, isAdmin);
  const tier = getRankTier(summary.completedCount);

  const email = (user.email || '').trim().slice(0, 150);

  const userRef = doc(db, 'users', uid);
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        email,
        displayName,
        photoUrl,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        unlimitedModeAllowed: isAdmin,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        displayName,
        photoUrl,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }

  const lbRef = doc(db, 'leaderboard', uid);
  try {
    const lbSnap = await getDoc(lbRef);
    const lbPayload = {
      uid,
      displayName,
      photoUrl,
      completedCount: summary.completedCount,
      highestUnlockedLevel: summary.highestUnlockedLevel,
      totalStars: summary.totalStars,
      totalTimeSeconds: summary.totalTimeSeconds,
      tierIndex: tier.index,
      isPublic: true,
      updatedAt: serverTimestamp(),
    };
    if (!lbSnap.exists()) {
      await setDoc(lbRef, lbPayload);
    } else {
      await updateDoc(lbRef, {
        displayName,
        photoUrl,
        completedCount: summary.completedCount,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        tierIndex: tier.index,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `leaderboard/${uid}`);
  }

  return { displayName, photoUrl };
}

/**
 * Persists a newly completed level record (clear time in seconds, stars, moves, bumps)
 * to personal history, leaderboard summary, and per-level ranking board.
 */
export async function saveLevelRecordCloud(
  user: User,
  displayName: string,
  photoUrl: string,
  levelId: number,
  newRecord: LevelCompletionRecord,
  allCompleted: CompletedLevelsMap
): Promise<void> {
  const uid = user.uid;
  const email = (user.email || '').trim().slice(0, 150);
  const safeName = sanitizeDisplayName(displayName, user.email);
  const safePhoto = sanitizePhotoUrl(photoUrl);
  const isAdmin = isAdminEmail(user.email);
  const summary = summarizeCompleted(allCompleted, isAdmin);
  const tier = getRankTier(summary.completedCount);

  const safeTime = Math.min(86400, Math.max(0, Math.floor(newRecord.bestTimeSeconds || 0)));
  const safeStars = Math.min(3, Math.max(1, Math.floor(newRecord.stars || 1)));
  const safeMoves = Math.min(10000, Math.max(1, Math.floor(newRecord.bestMoves || 1)));
  const safeBumps = Math.min(1000, Math.max(0, Math.floor(newRecord.minBumps || 0)));

  const histRef = doc(db, 'users', uid, 'levelHistory', String(levelId));
  try {
    const existingHist = await getDoc(histRef);
    if (!existingHist.exists()) {
      await setDoc(histRef, {
        uid,
        levelId,
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(histRef, {
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/levelHistory/${levelId}`);
  }

  const userRef = doc(db, 'users', uid);
  try {
    const existingUser = await getDoc(userRef);
    if (!existingUser.exists()) {
      await setDoc(userRef, {
        uid,
        email,
        displayName: safeName,
        photoUrl: safePhoto,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        unlimitedModeAllowed: isAdmin,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        highestUnlockedLevel: summary.highestUnlockedLevel,
        completedCount: summary.completedCount,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }

  const lbRef = doc(db, 'leaderboard', uid);
  try {
    const existingLb = await getDoc(lbRef);
    const lbPayload = {
      uid,
      displayName: safeName,
      photoUrl: safePhoto,
      completedCount: summary.completedCount,
      highestUnlockedLevel: summary.highestUnlockedLevel,
      totalStars: summary.totalStars,
      totalTimeSeconds: summary.totalTimeSeconds,
      tierIndex: tier.index,
      isPublic: true,
      updatedAt: serverTimestamp(),
    };
    if (!existingLb.exists()) {
      await setDoc(lbRef, lbPayload);
    } else {
      await updateDoc(lbRef, {
        displayName: safeName,
        photoUrl: safePhoto,
        completedCount: summary.completedCount,
        highestUnlockedLevel: summary.highestUnlockedLevel,
        totalStars: summary.totalStars,
        totalTimeSeconds: summary.totalTimeSeconds,
        tierIndex: tier.index,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `leaderboard/${uid}`);
  }

  const levelRecRef = doc(db, 'levels', String(levelId), 'records', uid);
  try {
    const existingRec = await getDoc(levelRecRef);
    if (!existingRec.exists()) {
      await setDoc(levelRecRef, {
        uid,
        levelId,
        displayName: safeName,
        photoUrl: safePhoto,
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(levelRecRef, {
        displayName: safeName,
        photoUrl: safePhoto,
        bestTimeSeconds: safeTime,
        stars: safeStars,
        bestMoves: safeMoves,
        minBumps: safeBumps,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `levels/${levelId}/records/${uid}`);
  }
}

/**
 * Flushes any level records completed while offline to the linked Gmail/Firestore account.
 * Leaves any failed items in the queue so they automatically retry next time the device is online.
 */
export async function syncPendingRecordsToCloud(
  user: User,
  displayName: string,
  photoUrl: string,
  allCompleted: CompletedLevelsMap
): Promise<{ syncedCount: number; remainingIds: number[] }> {
  const uid = user.uid;
  const pendingIds = loadPendingSyncIds(uid);
  if (pendingIds.length === 0) {
    return { syncedCount: 0, remainingIds: [] };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { syncedCount: 0, remainingIds: pendingIds };
  }

  const syncedIds: number[] = [];
  for (const lvlId of pendingIds) {
    const rec = allCompleted[lvlId];
    if (!rec) {
      syncedIds.push(lvlId);
      continue;
    }
    try {
      await saveLevelRecordCloud(user, displayName, photoUrl, lvlId, rec, allCompleted);
      syncedIds.push(lvlId);
    } catch (error) {
      if (isNetworkOfflineError(error)) {
        break;
      }
      console.error(`Pending sync failed for level ${lvlId}:`, error);
      break;
    }
  }

  const remainingIds =
    syncedIds.length > 0 ? removeSyncedIdsFromQueue(uid, syncedIds) : pendingIds;
  return { syncedCount: syncedIds.length, remainingIds };
}

export async function fetchGlobalLeaderboard(): Promise<(GlobalLeaderboardRow & { rank: number })[]> {
  const path = 'leaderboard';
  try {
    const q = query(
      collection(db, path),
      where('isPublic', '==', true),
      limit(100)
    );
    const snap = await getDocs(q);
    const rows: GlobalLeaderboardRow[] = [];
    snap.forEach((d) => {
      const data = d.data();
      rows.push({
        uid: String(data.uid || d.id),
        displayName: String(data.displayName || 'Player'),
        photoUrl: String(data.photoUrl || ''),
        completedCount: Number(data.completedCount) || 0,
        highestUnlockedLevel: Number(data.highestUnlockedLevel) || 1,
        totalStars: Number(data.totalStars) || 0,
        totalTimeSeconds: Number(data.totalTimeSeconds) || 0,
        tierIndex: Number(data.tierIndex) || 0,
      });
    });
    return sortGlobalLeaderboard(rows);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchLevelSpeedRecords(
  levelId: number
): Promise<(LevelSpeedRecordRow & { rank: number })[]> {
  const path = `levels/${levelId}/records`;
  try {
    const q = query(
      collection(db, 'levels', String(levelId), 'records'),
      where('isPublic', '==', true),
      limit(100)
    );
    const snap = await getDocs(q);
    const rows: LevelSpeedRecordRow[] = [];
    snap.forEach((d) => {
      const data = d.data();
      rows.push({
        uid: String(data.uid || d.id),
        levelId: Number(data.levelId) || levelId,
        displayName: String(data.displayName || 'Player'),
        photoUrl: String(data.photoUrl || ''),
        bestTimeSeconds: Number(data.bestTimeSeconds) || 0,
        stars: Number(data.stars) || 1,
        bestMoves: Number(data.bestMoves) || 1,
        minBumps: Number(data.minBumps) || 0,
      });
    });
    return sortLevelRecords(rows);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function toTimestampMs(val: unknown): number {
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis?: unknown }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  return 0;
}

/**
 * Admin-only: Fetches all Google-logged-in player profiles so Admin can see
 * total sign-ins and grant/revoke Unlimited (Zen) Mode permission.
 */
export async function fetchAllLoggedInPlayers(): Promise<AdminPlayerRow[]> {
  if (!isAdminEmail(auth.currentUser?.email)) {
    throw new Error('Unauthorized: Admin login required.');
  }
  const path = 'users';
  try {
    const q = query(collection(db, path), limit(500));
    const snap = await getDocs(q);
    const rows: AdminPlayerRow[] = [];
    snap.forEach((d) => {
      const data = d.data();
      const email = String(data.email || '');
      const rowIsAdmin = isAdminEmail(email);
      rows.push({
        uid: String(data.uid || d.id),
        email,
        displayName: String(data.displayName || 'Player'),
        photoUrl: String(data.photoUrl || ''),
        completedCount: Number(data.completedCount) || 0,
        highestUnlockedLevel: Number(data.highestUnlockedLevel) || 1,
        totalStars: Number(data.totalStars) || 0,
        unlimitedModeAllowed: rowIsAdmin || Boolean(data.unlimitedModeAllowed),
        updatedAtMs: toTimestampMs(data.updatedAt),
        createdAtMs: toTimestampMs(data.createdAt),
      });
    });
    return sortAdminPlayers(rows);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Admin-only: Grants or revokes Unlimited (Zen) Mode permission for a player.
 */
export async function setPlayerUnlimitedPermission(
  targetUid: string,
  allowed: boolean
): Promise<void> {
  if (!isAdminEmail(auth.currentUser?.email)) {
    throw new Error('Unauthorized: Only Admin can modify Unlimited Mode permission.');
  }
  const cleanUid = targetUid.trim();
  if (!cleanUid) {
    throw new Error('Invalid player ID.');
  }
  const path = `users/${cleanUid}`;
  try {
    await updateDoc(doc(db, 'users', cleanUid), {
      unlimitedModeAllowed: Boolean(allowed),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

