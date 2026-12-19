import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithCredential,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  AdminPlayerRow,
  CompletedLevelsMap,
  LevelCompletionRecord,
  TOTAL_GAME_LEVELS,
  addPendingSyncId,
  computeHighestUnlockedLevel,
  isAdminEmail,
  parsePendingSyncIds,
  removePendingSyncIds,
  resolveAuthCompletedMerge,
  sortAdminPlayers,
} from './game/playerProgression';
import {
  getNativeFirebaseAuthPlugin,
  isCapacitorNative,
  signOutNativeGoogle,
} from './game/nativeAuth';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Ignore persistence setup errors in restricted webviews
});

// Startup connectivity check per Firebase integration guidelines
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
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

export function isNetworkOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const msg =
    err instanceof Error
      ? err.message.toLowerCase()
      : typeof err === 'string'
      ? err.toLowerCase()
      : '';
  return (
    msg.includes('network-request-failed') ||
    msg.includes('unavailable') ||
    msg.includes('client is offline') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror')
  );
}

export function formatFirebaseAuthError(err: unknown): {
  code: string;
  userMessage: string | null;
} {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { code, userMessage: null };
  }
  if (code === 'auth/popup-blocked') {
    return {
      code,
      userMessage: 'Pop-up was blocked. Please allow pop-ups and try again.',
    };
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return {
      code,
      userMessage: `Sign-in is not enabled on "${host}" yet. Add it in Firebase Console -> Authentication -> Authorized domains, or use offline Backup.`,
    };
  }
  if (code === 'auth/apk-native-google-not-configured') {
    return {
      code,
      userMessage:
        'In-app Google Sync requires google-services.json and SHA-1 setup in Firebase Console for this APK. You can keep playing offline or use Save/Restore Backup below.',
    };
  }
  if (code === 'auth/native-google-config-error') {
    return {
      code,
      userMessage:
        'Google Sign-In configuration mismatch for this APK. Verify the SHA-1 fingerprint and google-services.json in Firebase Console.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      code,
      userMessage: 'No internet connection. You can keep playing offline and sync later.',
    };
  }
  return {
    code: code || 'auth/unknown',
    userMessage: 'Google sign-in could not finish. Please try again when online.',
  };
}

export interface CachedPlayerProfile {
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string;
  unlimitedModeAllowed: boolean;
}

const STORAGE_KEY_LAST_UID = 'amazego_last_auth_uid';
const STORAGE_KEY_CACHED_PROFILE_PREFIX = 'amazego_cached_profile_';
const STORAGE_KEY_PENDING_SYNC_PREFIX = 'amazego_pending_sync_';

export function saveCachedProfile(profile: CachedPlayerProfile): void {
  try {
    localStorage.setItem(
      `${STORAGE_KEY_CACHED_PROFILE_PREFIX}${profile.uid}`,
      JSON.stringify(profile)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedProfile(uid: string): CachedPlayerProfile | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_CACHED_PROFILE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedPlayerProfile>;
    if (!parsed.uid || parsed.uid !== uid) return null;
    return {
      uid: parsed.uid,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      displayName: typeof parsed.displayName === 'string' && parsed.displayName.trim()
        ? parsed.displayName.trim()
        : 'Player',
      photoUrl: typeof parsed.photoUrl === 'string' ? parsed.photoUrl : '',
      unlimitedModeAllowed: Boolean(parsed.unlimitedModeAllowed),
    };
  } catch {
    return null;
  }
}

export function loadPendingSyncIds(uid: string): number[] {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_PENDING_SYNC_PREFIX}${uid}`);
    return raw ? parsePendingSyncIds(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function enqueuePendingSyncId(uid: string, levelId: number): number[] {
  const next = addPendingSyncId(loadPendingSyncIds(uid), levelId);
  try {
    localStorage.setItem(`${STORAGE_KEY_PENDING_SYNC_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeSyncedIdsFromQueue(uid: string, syncedIds: number[]): number[] {
  const next = removePendingSyncIds(loadPendingSyncIds(uid), syncedIds);
  try {
    localStorage.setItem(`${STORAGE_KEY_PENDING_SYNC_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

function getLastAuthUid(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY_LAST_UID);
  } catch {
    return null;
  }
}

function setLastAuthUid(uid: string | null): void {
  try {
    if (uid) {
      localStorage.setItem(STORAGE_KEY_LAST_UID, uid);
    } else {
      localStorage.removeItem(STORAGE_KEY_LAST_UID);
    }
  } catch {
    // Ignore storage errors
  }
}

function sanitizeDisplayName(name: string | null | undefined, email?: string | null): string {
  const fallback = (email || 'Player').split('@')[0] || 'Player';
  const cleaned = (name || fallback).trim().slice(0, 50);
  return cleaned.length > 0 ? cleaned : 'Player';
}

function sanitizePhotoUrl(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return '';
  return url.length <= 80000 ? url : '';
}

function clampRecord(record: LevelCompletionRecord): {
  stars: number;
  bestMoves: number;
  bestTimeSeconds: number;
  minBumps: number;
} {
  return {
    stars: Math.min(3, Math.max(1, Math.floor(Number(record.stars) || 1))),
    bestMoves: Math.min(10000, Math.max(1, Math.floor(Number(record.bestMoves) || 1))),
    bestTimeSeconds: Math.min(86400, Math.max(0, Math.floor(Number(record.bestTimeSeconds) || 0))),
    minBumps: Math.min(1000, Math.max(0, Math.floor(Number(record.minBumps) || 0))),
  };
}

function computeProgressTotals(completedLevels: CompletedLevelsMap): {
  completedCount: number;
  highestUnlockedLevel: number;
  totalStars: number;
  totalTimeSeconds: number;
} {
  const entries = Object.values(completedLevels);
  const completedCount = Math.min(TOTAL_GAME_LEVELS, entries.length);
  const highestUnlockedLevel = computeHighestUnlockedLevel(completedLevels, false);
  const totalStars = Math.min(
    1500,
    entries.reduce((sum, rec) => sum + Math.min(3, Math.max(1, Math.floor(rec.stars || 1))), 0)
  );
  const totalTimeSeconds = Math.min(
    9000000,
    entries.reduce((sum, rec) => sum + Math.max(0, Math.floor(rec.bestTimeSeconds || 0)), 0)
  );
  return { completedCount, highestUnlockedLevel, totalStars, totalTimeSeconds };
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val) {
    try {
      return Number((val as { toMillis: () => number }).toMillis()) || 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

function makeAuthError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export async function signInWithGoogleAccount(): Promise<User> {
  if (isCapacitorNative()) {
    const plugin = getNativeFirebaseAuthPlugin();
    if (!plugin) {
      // Never fall back to signInWithPopup inside Android WebView — that ejects Chrome
      // to firebaseapp.com/__/auth/handler and shows "The requested action is invalid."
      throw makeAuthError(
        'auth/apk-native-google-not-configured',
        'Native Google Sign-In plugin is not configured in this APK build.'
      );
    }

    try {
      const result = await plugin.signInWithGoogle({
        skipNativeAuth: true,
        useCredentialManager: true,
      });
      const idToken = result?.credential?.idToken;
      if (!idToken) {
        throw makeAuthError(
          'auth/popup-closed-by-user',
          'No Google ID token returned.'
        );
      }
      const credential = GoogleAuthProvider.credential(idToken);
      const cred = await signInWithCredential(auth, credential);
      return cred.user;
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (
        msg.includes('cancel') ||
        msg.includes('closed') ||
        msg.includes('no credential') ||
        msg.includes('12501')
      ) {
        throw makeAuthError('auth/popup-closed-by-user', 'Sign-in cancelled.');
      }
      if (
        msg.includes('developer_error') ||
        msg.includes('10:') ||
        msg.includes('12500') ||
        msg.includes('sha')
      ) {
        throw makeAuthError(
          'auth/native-google-config-error',
          'Native Google Sign-In configuration mismatch.'
        );
      }
      if (isNetworkOfflineError(err)) {
        throw makeAuthError('auth/network-request-failed', 'No internet connection.');
      }
      throw err;
    }
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signOutPlayer(): Promise<void> {
  setLastAuthUid(null);
  if (isCapacitorNative()) {
    await signOutNativeGoogle();
  }
  await signOut(auth);
}

/**
 * Syncs the authenticated player's profile and level history strictly for cloud backup
 * and Admin permission lookup (no public leaderboard writes).
 */
export async function syncPlayerOnAuth(
  user: User,
  localCompleted: CompletedLevelsMap
): Promise<{
  profile: CachedPlayerProfile;
  mergedCompleted: CompletedLevelsMap;
}> {
  const uid = user.uid;
  const userRef = doc(db, 'users', uid);
  const userPath = `users/${uid}`;
  const adminFlag = isAdminEmail(user.email);

  let userSnap;
  try {
    userSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  const isNewCloudAccount = !userSnap.exists();
  const previousUid = getLastAuthUid();
  setLastAuthUid(uid);

  const cloudCompleted: CompletedLevelsMap = {};
  if (!isNewCloudAccount) {
    const historyPath = `users/${uid}/levelHistory`;
    try {
      const historySnap = await getDocs(collection(db, historyPath));
      historySnap.forEach((docSnap) => {
        const d = docSnap.data();
        const lvlId = Math.floor(Number(d.levelId ?? docSnap.id));
        if (lvlId >= 1 && lvlId <= TOTAL_GAME_LEVELS) {
          cloudCompleted[lvlId] = clampRecord({
            stars: Number(d.stars),
            bestMoves: Number(d.bestMoves),
            bestTimeSeconds: Number(d.bestTimeSeconds),
            minBumps: Number(d.minBumps),
          });
        }
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, historyPath);
    }
  }

  const { mergedCompleted, newlyMergedIds } = resolveAuthCompletedMerge({
    isNewCloudAccount,
    previousUid,
    currentUid: uid,
    cloudCompleted,
    localCompleted,
  });

  const totals = computeProgressTotals(mergedCompleted);

  if (isNewCloudAccount) {
    const profile: CachedPlayerProfile = {
      uid,
      email: (user.email || '').slice(0, 150),
      displayName: sanitizeDisplayName(user.displayName, user.email),
      photoUrl: sanitizePhotoUrl(user.photoURL),
      unlimitedModeAllowed: adminFlag,
    };
    try {
      await setDoc(userRef, {
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName,
        photoUrl: profile.photoUrl,
        highestUnlockedLevel: totals.highestUnlockedLevel,
        completedCount: totals.completedCount,
        totalStars: totals.totalStars,
        totalTimeSeconds: totals.totalTimeSeconds,
        unlimitedModeAllowed: profile.unlimitedModeAllowed,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
    saveCachedProfile(profile);
    return { profile, mergedCompleted };
  }

  const data = userSnap.data() ?? {};
  const profile: CachedPlayerProfile = {
    uid,
    email: typeof data.email === 'string' ? data.email : (user.email || '').slice(0, 150),
    displayName: sanitizeDisplayName(
      typeof data.displayName === 'string' ? data.displayName : user.displayName,
      user.email
    ),
    photoUrl: sanitizePhotoUrl(
      typeof data.photoUrl === 'string' && data.photoUrl ? data.photoUrl : user.photoURL
    ),
    unlimitedModeAllowed: adminFlag || Boolean(data.unlimitedModeAllowed),
  };

  try {
    await updateDoc(userRef, {
      displayName: profile.displayName,
      photoUrl: profile.photoUrl,
      highestUnlockedLevel: totals.highestUnlockedLevel,
      completedCount: totals.completedCount,
      totalStars: totals.totalStars,
      totalTimeSeconds: totals.totalTimeSeconds,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }

  for (const lvlId of newlyMergedIds) {
    const rec = mergedCompleted[lvlId];
    if (!rec) continue;
    await upsertUserLevelHistory(uid, lvlId, rec);
  }

  saveCachedProfile(profile);
  return { profile, mergedCompleted };
}

async function upsertUserLevelHistory(
  uid: string,
  levelId: number,
  record: LevelCompletionRecord
): Promise<void> {
  const safeId = Math.floor(levelId);
  if (safeId < 1 || safeId > TOTAL_GAME_LEVELS) return;
  const clamped = clampRecord(record);
  const path = `users/${uid}/levelHistory/${safeId}`;
  const ref = doc(db, 'users', uid, 'levelHistory', String(safeId));
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        levelId: safeId,
        bestTimeSeconds: clamped.bestTimeSeconds,
        stars: clamped.stars,
        bestMoves: clamped.bestMoves,
        minBumps: clamped.minBumps,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        bestTimeSeconds: clamped.bestTimeSeconds,
        stars: clamped.stars,
        bestMoves: clamped.bestMoves,
        minBumps: clamped.minBumps,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updatePlayerProfileCloud(
  user: User,
  nextName: string,
  nextPhotoUrl: string,
  completedLevels: CompletedLevelsMap
): Promise<CachedPlayerProfile> {
  const uid = user.uid;
  const profile: CachedPlayerProfile = {
    uid,
    email: (user.email || '').slice(0, 150),
    displayName: sanitizeDisplayName(nextName, user.email),
    photoUrl: sanitizePhotoUrl(nextPhotoUrl),
    unlimitedModeAllowed:
      loadCachedProfile(uid)?.unlimitedModeAllowed ?? isAdminEmail(user.email),
  };
  const totals = computeProgressTotals(completedLevels);
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: profile.displayName,
      photoUrl: profile.photoUrl,
      highestUnlockedLevel: totals.highestUnlockedLevel,
      completedCount: totals.completedCount,
      totalStars: totals.totalStars,
      totalTimeSeconds: totals.totalTimeSeconds,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  saveCachedProfile(profile);
  return profile;
}

export async function saveLevelRecordCloud(
  user: User,
  displayName: string,
  photoUrl: string,
  levelId: number,
  record: LevelCompletionRecord,
  allCompleted: CompletedLevelsMap
): Promise<void> {
  const uid = user.uid;
  await upsertUserLevelHistory(uid, levelId, record);
  const totals = computeProgressTotals(allCompleted);
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: sanitizeDisplayName(displayName, user.email),
      photoUrl: sanitizePhotoUrl(photoUrl),
      highestUnlockedLevel: totals.highestUnlockedLevel,
      completedCount: totals.completedCount,
      totalStars: totals.totalStars,
      totalTimeSeconds: totals.totalTimeSeconds,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function syncPendingRecordsToCloud(
  user: User,
  displayName: string,
  photoUrl: string,
  allCompleted: CompletedLevelsMap
): Promise<{ syncedIds: number[]; remainingIds: number[] }> {
  const pendingIds = loadPendingSyncIds(user.uid);
  if (pendingIds.length === 0) {
    return { syncedIds: [], remainingIds: [] };
  }
  const syncedIds: number[] = [];
  for (const lvlId of pendingIds) {
    const rec = allCompleted[lvlId];
    if (!rec) {
      syncedIds.push(lvlId);
      continue;
    }
    try {
      await upsertUserLevelHistory(user.uid, lvlId, rec);
      syncedIds.push(lvlId);
    } catch {
      // Stop on first transient error; remaining IDs stay queued
      break;
    }
  }
  if (syncedIds.length > 0) {
    const totals = computeProgressTotals(allCompleted);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: sanitizeDisplayName(displayName, user.email),
        photoUrl: sanitizePhotoUrl(photoUrl),
        highestUnlockedLevel: totals.highestUnlockedLevel,
        completedCount: totals.completedCount,
        totalStars: totals.totalStars,
        totalTimeSeconds: totals.totalTimeSeconds,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Profile summary will refresh on next sync
    }
  }
  const remainingIds = removeSyncedIdsFromQueue(user.uid, syncedIds);
  return { syncedIds, remainingIds };
}

/**
 * Admin-only: Lists synced users (bounded to 100 docs) so Admin can grant/revoke
 * Unlimited Mode permission.
 */
export async function listAllUsersForAdmin(): Promise<AdminPlayerRow[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    const rows: AdminPlayerRow[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      rows.push({
        uid: typeof d.uid === 'string' ? d.uid : docSnap.id,
        email: typeof d.email === 'string' ? d.email : '',
        displayName: typeof d.displayName === 'string' && d.displayName.trim() ? d.displayName : 'Player',
        photoUrl: typeof d.photoUrl === 'string' ? d.photoUrl : '',
        completedCount: Number(d.completedCount) || 0,
        highestUnlockedLevel: Number(d.highestUnlockedLevel) || 1,
        totalStars: Number(d.totalStars) || 0,
        unlimitedModeAllowed: Boolean(d.unlimitedModeAllowed),
        updatedAtMs: toTimestampMs(d.updatedAt),
        createdAtMs: toTimestampMs(d.createdAt),
      });
    });
    return sortAdminPlayers(rows);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/**
 * Admin-only: Grants or revokes Unlimited (Zen) Mode permission for a player.
 * Strictly updates only `unlimitedModeAllowed` and `updatedAt` per firestore.rules.
 */
export async function setUserUnlimitedPermission(
  targetUid: string,
  allowed: boolean
): Promise<void> {
  const path = `users/${targetUid}`;
  try {
    await updateDoc(doc(db, 'users', targetUid), {
      unlimitedModeAllowed: Boolean(allowed),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
