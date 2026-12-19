import React, { useState, useEffect, useRef, useCallback } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  TOTAL_LEVELS,
  getAmazeGoLevel,
} from './game/amazeGoLevels';
import { ArrowPath, AmazeGoLevel, getEscapableArrows } from './game/amazeGoLogic';
import { MusicTrackId, SoundPresetId, amazeGoAudio } from './game/amazeGoAudio';
import {
  CompletedLevelsMap,
  MAX_HINTS_PER_LEVEL,
  canUseUnlimitedMode,
  computeHighestUnlockedLevel,
  consumeHintAllowance,
  isAdminEmail,
  isLevelUnlocked,
} from './game/playerProgression';
import {
  auth,
  db,
  enqueuePendingSyncId,
  formatFirebaseAuthError,
  isNetworkOfflineError,
  loadCachedProfile,
  loadPendingSyncIds,
  removeSyncedIdsFromQueue,
  saveCachedProfile,
  saveLevelRecordCloud,
  signInWithGoogleAccount,
  signOutPlayer,
  syncPendingRecordsToCloud,
  syncPlayerOnAuth,
  updatePlayerProfileCloud,
} from './firebase';
import { AmazeGoTitleScreen } from './components/AmazeGoTitleScreen';
import { BrainFasterSplashScreen } from './components/BrainFasterSplashScreen';
import { AmazeGoHUD } from './components/AmazeGoHUD';
import { AmazeGoBoard } from './components/AmazeGoBoard';
import { AmazeGoLevelSelect } from './components/AmazeGoLevelSelect';
import { AmazeGoVictory } from './components/AmazeGoVictory';
import { AmazeGoGameOver } from './components/AmazeGoGameOver';
import { PlayerAuthProfileModal } from './components/PlayerAuthProfileModal';
import { RecordsLeaderboardModal } from './components/RecordsLeaderboardModal';
import { SoundPickerModal } from './components/SoundPickerModal';
import { SettingsModal } from './components/SettingsModal';
import { AmazeGoShowcaseIntro } from './components/AmazeGoShowcaseIntro';
import { AdminUsersModal } from './components/AdminUsersModal';

const STORAGE_KEY_COMPLETED = 'amazego_completed_levels';
const STORAGE_KEY_PROFILE = 'amazego_local_profile';

interface LocalProfile {
  displayName: string;
  photoUrl: string;
}

function loadLocalCompleted(): CompletedLevelsMap {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_COMPLETED);
    return saved ? (JSON.parse(saved) as CompletedLevelsMap) : {};
  } catch {
    return {};
  }
}

function loadLocalProfile(): LocalProfile {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_PROFILE);
    if (!saved) return { displayName: 'Player', photoUrl: '' };
    const parsed = JSON.parse(saved) as Partial<LocalProfile>;
    return {
      displayName:
        typeof parsed.displayName === 'string' && parsed.displayName.trim()
          ? parsed.displayName.trim()
          : 'Player',
      photoUrl: typeof parsed.photoUrl === 'string' ? parsed.photoUrl : '',
    };
  } catch {
    return { displayName: 'Player', photoUrl: '' };
  }
}

function saveLocalProfile(profile: LocalProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const [view, setView] = useState<'splash' | 'title' | 'playing'>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') return 'playing';
      if (params.get('skipSplash') === '1') return 'title';
    } catch {
      // Ignore
    }
    return 'splash';
  });

  // Optional Google Sync & Admin Permissions state
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string>(() => loadLocalProfile().displayName);
  const [photoUrl, setPhotoUrl] = useState<string>(() => loadLocalProfile().photoUrl);
  const [unlimitedModeAllowed, setUnlimitedModeAllowed] = useState<boolean>(false);
  const [unlimitedNotice, setUnlimitedNotice] = useState<string | null>(null);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isSyncingNow, setIsSyncingNow] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const unlimitedNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const needsInitialCloudSyncRef = useRef<boolean>(false);
  const authUserRef = useRef<User | null>(null);
  authUserRef.current = authUser;
  const displayNameRef = useRef<string>(displayName);
  displayNameRef.current = displayName;
  const photoUrlRef = useRef<string>(photoUrl);
  photoUrlRef.current = photoUrl;

  // Completed levels registry (Offline-first + optional Google Sync)
  const [completedLevels, setCompletedLevels] = useState<CompletedLevelsMap>(loadLocalCompleted);
  const completedRef = useRef<CompletedLevelsMap>(completedLevels);
  completedRef.current = completedLevels;

  const isAdmin = isAdminEmail(authUser?.email);
  const canPlayUnlimited = canUseUnlimitedMode(isAdmin, unlimitedModeAllowed);
  const highestUnlockedLevel = computeHighestUnlockedLevel(completedLevels, isAdmin);
  const completedCount = Object.keys(completedLevels).length;

  const [currentLevel, setCurrentLevel] = useState<AmazeGoLevel>(() => {
    const initial = loadLocalCompleted();
    const startId = computeHighestUnlockedLevel(initial, false);
    return getAmazeGoLevel(startId);
  });
  const [activeArrows, setActiveArrows] = useState<ArrowPath[]>(() => [...currentLevel.arrows]);
  const [hintsRemaining, setHintsRemaining] = useState<number>(MAX_HINTS_PER_LEVEL);
  const [moves, setMoves] = useState<number>(0);
  const [blockedCount, setBlockedCount] = useState<number>(0);
  const [hearts, setHearts] = useState<number>(() => currentLevel.maxHearts);
  const [clearedByGoldenKey, setClearedByGoldenKey] = useState<boolean>(false);
  const [customArrowColor, setCustomArrowColor] = useState<string | null>(null);
  const [showGuideline, setShowGuideline] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('amazego_grid_lines_enabled');
      return saved === 'true';
    } catch {
      return false;
    }
  });
  const [isZenMode, setIsZenMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('amazego_zen_mode') === 'true';
    } catch {
      return false;
    }
  });
  const effectiveZenMode = canPlayUnlimited && isZenMode;

  const [isMuted, setIsMuted] = useState<boolean>(() => amazeGoAudio.getMuted());
  const [vibrationEnabled, setVibrationEnabled] = useState<boolean>(() =>
    amazeGoAudio.isVibrationEnabled()
  );
  const [musicEnabled, setMusicEnabled] = useState<boolean>(() =>
    amazeGoAudio.isMusicEnabled()
  );
  const [musicTrack, setMusicTrack] = useState<MusicTrackId>(() =>
    amazeGoAudio.getMusicTrack()
  );
  const [soundPreset, setSoundPreset] = useState<SoundPresetId>(() => amazeGoAudio.getPreset());
  const [hintArrowId, setHintArrowId] = useState<string | null>(null);

  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gameOverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const urlInitDoneRef = useRef<boolean>(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const currentLevelIdRef = useRef(currentLevel.id);
  currentLevelIdRef.current = currentLevel.id;
  const [boardResetNonce, setBoardResetNonce] = useState<number>(0);

  // Timer
  const [timeSeconds, setTimeSeconds] = useState<number>(0);
  const timeSecondsRef = useRef<number>(0);
  timeSecondsRef.current = timeSeconds;
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const resetRoundCounters = useCallback(() => {
    if (hintTimerRef.current) {
      clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
    if (gameOverTimerRef.current) {
      clearTimeout(gameOverTimerRef.current);
      gameOverTimerRef.current = null;
    }
    setBoardResetNonce((n) => n + 1);
    amazeGoAudio.resetCombo();
  }, []);

  useEffect(() => {
    return () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (gameOverTimerRef.current) clearTimeout(gameOverTimerRef.current);
      if (unlimitedNoticeTimerRef.current) clearTimeout(unlimitedNoticeTimerRef.current);
    };
  }, []);

  // Modals
  const [isLevelSelectOpen, setIsLevelSelectOpen] = useState<boolean>(false);
  const [isVictoryOpen, setIsVictoryOpen] = useState<boolean>(false);
  const [isGameOverOpen, setIsGameOverOpen] = useState<boolean>(false);
  const [isProfileOpen, setIsProfileOpen] = useState<boolean>(false);
  const [isRecordsOpen, setIsRecordsOpen] = useState<boolean>(false);
  const [isSoundPickerOpen, setIsSoundPickerOpen] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState<boolean>(false);
  const [showShowcaseIntro, setShowShowcaseIntro] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('skipIntro') === '1') return false;
      const initial = loadLocalCompleted();
      const startId = computeHighestUnlockedLevel(initial, false);
      return getAmazeGoLevel(startId).isAnimatedShowcase === true;
    } catch {
      return false;
    }
  });

  // Load any unlocked level 1..500
  const loadLevel = useCallback(
    (levelId: number, overrideUnlockedMax?: number, overrideAdmin?: boolean) => {
      const effectiveMax = overrideUnlockedMax ?? highestUnlockedLevel;
      const effectiveAdmin = overrideAdmin ?? isAdmin;
      const targetId = isLevelUnlocked(levelId, effectiveMax, effectiveAdmin)
        ? levelId
        : effectiveMax;
      const lvl = getAmazeGoLevel(targetId);
      setCurrentLevel(lvl);
      setActiveArrows([...lvl.arrows]);
      setHintsRemaining(MAX_HINTS_PER_LEVEL);
      setMoves(0);
      setBlockedCount(0);
      setHearts(lvl.maxHearts);
      setClearedByGoldenKey(false);
      setHintArrowId(null);
      setIsVictoryOpen(false);
      setIsGameOverOpen(false);
      setTimeSeconds(0);
      setShowShowcaseIntro(!!lvl.isAnimatedShowcase);
      resetRoundCounters();
    },
    [highestUnlockedLevel, isAdmin, resetRoundCounters]
  );

  // Ensure unpermitted players cannot keep Unlimited Mode active
  useEffect(() => {
    if (!canPlayUnlimited && isZenMode) {
      setIsZenMode(false);
      try {
        localStorage.setItem('amazego_zen_mode', 'false');
      } catch {
        // Ignore
      }
    }
  }, [canPlayUnlimited, isZenMode]);

  const performCloudSync = useCallback(async (user: User) => {
    setIsAuthLoading(true);
    setAuthError(null);
    try {
      const { profile, mergedCompleted } = await syncPlayerOnAuth(user, completedRef.current);
      needsInitialCloudSyncRef.current = false;
      saveCachedProfile(profile);
      setDisplayName(profile.displayName);
      setPhotoUrl(profile.photoUrl);
      setUnlimitedModeAllowed(profile.unlimitedModeAllowed);
      saveLocalProfile({ displayName: profile.displayName, photoUrl: profile.photoUrl });
      setCompletedLevels(mergedCompleted);
      try {
        localStorage.setItem(STORAGE_KEY_COMPLETED, JSON.stringify(mergedCompleted));
      } catch {
        // LocalStorage fallback
      }

      const flushRes = await syncPendingRecordsToCloud(
        user,
        profile.displayName,
        profile.photoUrl,
        mergedCompleted
      );
      setPendingSyncCount(flushRes.remainingIds.length);

      const hasUrlLevel = new URLSearchParams(window.location.search).has('level');
      if (!hasUrlLevel) {
        const isUserAdmin = isAdminEmail(user.email);
        const syncedLevelId = computeHighestUnlockedLevel(mergedCompleted, false);
        const curUnlocked = isLevelUnlocked(
          currentLevelIdRef.current,
          syncedLevelId,
          isUserAdmin
        );
        if (
          viewRef.current !== 'playing' ||
          !curUnlocked ||
          Object.keys(mergedCompleted).length === 0
        ) {
          const syncedLevel = getAmazeGoLevel(syncedLevelId);
          setCurrentLevel(syncedLevel);
          setActiveArrows([...syncedLevel.arrows]);
          setHearts(syncedLevel.maxHearts);
          setHintsRemaining(MAX_HINTS_PER_LEVEL);
          setMoves(0);
          setBlockedCount(0);
          setClearedByGoldenKey(false);
          setShowShowcaseIntro(!!syncedLevel.isAnimatedShowcase);
        }
      }
    } catch (err) {
      needsInitialCloudSyncRef.current = true;
      if (!isNetworkOfflineError(err)) {
        console.error('Failed syncing player profile:', err);
      }
      const cached = loadCachedProfile(user.uid);
      setDisplayName(
        cached?.displayName || user.displayName || user.email?.split('@')[0] || 'Player'
      );
      setPhotoUrl(cached?.photoUrl ?? user.photoURL ?? '');
      setUnlimitedModeAllowed(cached?.unlimitedModeAllowed ?? isAdminEmail(user.email));
      setPendingSyncCount(loadPendingSyncIds(user.uid).length);
    } finally {
      setIsAuthLoading(false);
    }
  }, []);

  // Firebase Auth listener + offline-safe hydration + automatic pending sync on reconnect
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      setAuthReady(true);

      if (!user) {
        needsInitialCloudSyncRef.current = false;
        const localProf = loadLocalProfile();
        setDisplayName(localProf.displayName);
        setPhotoUrl(localProf.photoUrl);
        setUnlimitedModeAllowed(false);
        setPendingSyncCount(0);
        setSyncMessage(null);
        setIsAdminPanelOpen(false);
        return;
      }

      const cached = loadCachedProfile(user.uid);
      if (cached) {
        setDisplayName(cached.displayName);
        setPhotoUrl(cached.photoUrl);
        setUnlimitedModeAllowed(cached.unlimitedModeAllowed);
      } else {
        setDisplayName(user.displayName || user.email?.split('@')[0] || 'Player');
        setPhotoUrl(user.photoURL || '');
        setUnlimitedModeAllowed(isAdminEmail(user.email));
      }
      setPendingSyncCount(loadPendingSyncIds(user.uid).length);

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        needsInitialCloudSyncRef.current = true;
        return;
      }

      await performCloudSync(user);
    });

    const handleSyncResume = () => {
      const user = authUserRef.current;
      if (!user || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      if (needsInitialCloudSyncRef.current) {
        void performCloudSync(user);
      } else if (loadPendingSyncIds(user.uid).length > 0) {
        void syncPendingRecordsToCloud(
          user,
          displayNameRef.current,
          photoUrlRef.current,
          completedRef.current
        ).then((res) => {
          setPendingSyncCount(res.remainingIds.length);
        });
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleSyncResume();
      }
    };

    window.addEventListener('online', handleSyncResume);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('online', handleSyncResume);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsub();
    };
  }, [performCloudSync]);

  // Live single-document listener for Admin Unlimited Mode permission updates
  const authUid = authUser?.uid;
  const authEmail = authUser?.email;
  useEffect(() => {
    if (!authReady || !authUid) return;
    const unsubscribe = onSnapshot(
      doc(db, 'users', authUid),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          const nextUnlimited =
            isAdminEmail(authEmail) || Boolean(d.unlimitedModeAllowed);
          setUnlimitedModeAllowed(nextUnlimited);
          const curCached = loadCachedProfile(authUid);
          if (curCached) {
            saveCachedProfile({ ...curCached, unlimitedModeAllowed: nextUnlimited });
          }
        }
      },
      (err) => {
        if (!isNetworkOfflineError(err)) {
          console.error('Permission listener error:', err);
        }
      }
    );
    return unsubscribe;
  }, [authReady, authUid, authEmail]);

  const handleGoogleLogin = async () => {
    setIsAuthLoading(true);
    setAuthError(null);
    try {
      await signInWithGoogleAccount();
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      if (formatted.userMessage) {
        setAuthError(formatted.userMessage);
      }
    } finally {
      setIsAuthLoading(false);
    }
  };

  const handleSyncNow = async () => {
    if (!authUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncMessage('Offline right now. Progress will sync once connected.');
      return;
    }
    setIsSyncingNow(true);
    setSyncMessage(null);
    try {
      const { profile, mergedCompleted } = await syncPlayerOnAuth(authUser, completedRef.current);
      needsInitialCloudSyncRef.current = false;
      saveCachedProfile(profile);
      setDisplayName(profile.displayName);
      setPhotoUrl(profile.photoUrl);
      setUnlimitedModeAllowed(profile.unlimitedModeAllowed);
      setCompletedLevels(mergedCompleted);
      try {
        localStorage.setItem(STORAGE_KEY_COMPLETED, JSON.stringify(mergedCompleted));
      } catch {
        // Ignore storage errors
      }
      const flushRes = await syncPendingRecordsToCloud(
        authUser,
        profile.displayName,
        profile.photoUrl,
        mergedCompleted
      );
      setPendingSyncCount(flushRes.remainingIds.length);
      setSyncMessage(
        flushRes.remainingIds.length === 0
          ? 'Synced with your Google account.'
          : `${flushRes.remainingIds.length} level(s) waiting to sync.`
      );
    } catch {
      setSyncMessage('Sync paused. Please check your connection and try again.');
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleSignOut = async () => {
    await signOutPlayer();
    setCompletedLevels({});
    try {
      localStorage.removeItem(STORAGE_KEY_COMPLETED);
    } catch {
      // Ignore
    }
    const levelOne = getAmazeGoLevel(1);
    setCurrentLevel(levelOne);
    setActiveArrows([...levelOne.arrows]);
    setHearts(levelOne.maxHearts);
    setHintsRemaining(MAX_HINTS_PER_LEVEL);
    setMoves(0);
    setBlockedCount(0);
    setClearedByGoldenKey(false);
    setHintArrowId(null);
    setShowShowcaseIntro(false);
    resetRoundCounters();
    setIsProfileOpen(false);
  };

  const handleSaveProfile = (nextName: string, nextPhotoUrl: string) => {
    const cleanName = nextName.trim() || 'Player';
    setDisplayName(cleanName);
    setPhotoUrl(nextPhotoUrl);
    saveLocalProfile({ displayName: cleanName, photoUrl: nextPhotoUrl });

    if (authUser && (typeof navigator === 'undefined' || navigator.onLine)) {
      void updatePlayerProfileCloud(
        authUser,
        cleanName,
        nextPhotoUrl,
        completedRef.current
      ).catch((err) => {
        if (!isNetworkOfflineError(err)) {
          console.error('Failed updating profile in cloud:', err);
        }
      });
    }
  };

  const handleImportBackup = (data: {
    displayName?: string;
    photoUrl?: string;
    completedLevels: CompletedLevelsMap;
  }) => {
    const nextName =
      typeof data.displayName === 'string' && data.displayName.trim()
        ? data.displayName.trim()
        : displayName;
    const nextPhoto = typeof data.photoUrl === 'string' ? data.photoUrl : photoUrl;
    setDisplayName(nextName);
    setPhotoUrl(nextPhoto);
    saveLocalProfile({ displayName: nextName, photoUrl: nextPhoto });

    const merged: CompletedLevelsMap = { ...completedRef.current };
    const importedIds: number[] = [];
    for (const [idStr, rec] of Object.entries(data.completedLevels)) {
      const id = Number(idStr);
      if (!Number.isInteger(id) || id < 1 || id > TOTAL_LEVELS) continue;
      importedIds.push(id);
      const prev = merged[id];
      if (!prev) {
        merged[id] = rec;
      } else {
        merged[id] = {
          stars: Math.max(prev.stars, rec.stars),
          bestMoves: Math.min(prev.bestMoves, rec.bestMoves),
          bestTimeSeconds:
            prev.bestTimeSeconds !== undefined && rec.bestTimeSeconds !== undefined
              ? Math.min(prev.bestTimeSeconds, rec.bestTimeSeconds)
              : rec.bestTimeSeconds ?? prev.bestTimeSeconds,
          minBumps:
            prev.minBumps !== undefined && rec.minBumps !== undefined
              ? Math.min(prev.minBumps, rec.minBumps)
              : rec.minBumps ?? prev.minBumps,
        };
      }
    }

    setCompletedLevels(merged);
    try {
      localStorage.setItem(STORAGE_KEY_COMPLETED, JSON.stringify(merged));
    } catch {
      // Ignore storage errors
    }

    if (authUser && importedIds.length > 0) {
      let queued: number[] = [];
      for (const id of importedIds) {
        queued = enqueuePendingSyncId(authUser.uid, id);
      }
      setPendingSyncCount(queued.length);
    }

    const nextUnlocked = computeHighestUnlockedLevel(merged, isAdmin);
    loadLevel(nextUnlocked, nextUnlocked, isAdmin);
  };

  // URL params support (?level=1&autostart=1)
  useEffect(() => {
    if (urlInitDoneRef.current) return;
    urlInitDoneRef.current = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const lvlParam = params.get('level');
      if (lvlParam) {
        const parsed = parseInt(lvlParam, 10);
        if (!isNaN(parsed) && parsed >= 1 && parsed <= TOTAL_LEVELS) {
          loadLevel(parsed);
        }
      }
      if (params.get('autostart') === '1') {
        setView('playing');
      }
      if (params.get('skipIntro') === '1') {
        setShowShowcaseIntro(false);
      }
    } catch {
      // Ignore URL errors
    }
  }, [loadLevel]);

  // Sync body dataset state
  useEffect(() => {
    if (view === 'splash') {
      document.body.dataset.state = 'splash';
    } else if (view === 'title') {
      document.body.dataset.state = 'title';
    } else if (isVictoryOpen) {
      document.body.dataset.state = 'victory';
    } else if (isGameOverOpen) {
      document.body.dataset.state = 'gameover';
    } else {
      document.body.dataset.state = 'playing';
    }
  }, [view, isVictoryOpen, isGameOverOpen]);

  // Timer loop during active gameplay
  useEffect(() => {
    if (
      view === 'playing' &&
      !showShowcaseIntro &&
      !isVictoryOpen &&
      !isGameOverOpen &&
      !isLevelSelectOpen &&
      !isProfileOpen &&
      !isRecordsOpen &&
      !isSoundPickerOpen &&
      !isSettingsOpen &&
      !isAdminPanelOpen
    ) {
      timerRef.current = setInterval(() => {
        setTimeSeconds((t) => t + 1);
      }, 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [
    view,
    showShowcaseIntro,
    isVictoryOpen,
    isGameOverOpen,
    isLevelSelectOpen,
    isProfileOpen,
    isRecordsOpen,
    isSoundPickerOpen,
    isSettingsOpen,
    isAdminPanelOpen,
  ]);

  // Victory detection + local save + optional Google Sync queue
  useEffect(() => {
    if (
      view === 'playing' &&
      !isVictoryOpen &&
      !isGameOverOpen &&
      moves > 0 &&
      (activeArrows.length === 0 || clearedByGoldenKey) &&
      currentLevel.arrows.length > 0
    ) {
      const stars = blockedCount === 0 ? 3 : blockedCount <= 2 ? 2 : 1;
      const prevLevel = completedRef.current[currentLevel.id];
      const elapsedSec = timeSecondsRef.current;
      const nextBestTime =
        prevLevel?.bestTimeSeconds !== undefined
          ? Math.min(elapsedSec, prevLevel.bestTimeSeconds)
          : elapsedSec;
      const nextMinBumps =
        prevLevel?.minBumps !== undefined
          ? Math.min(blockedCount, prevLevel.minBumps)
          : blockedCount;
      const newRecord = {
        stars: Math.max(stars, prevLevel?.stars || 0),
        bestMoves: Math.min(moves, prevLevel?.bestMoves || moves),
        bestTimeSeconds: nextBestTime,
        minBumps: nextMinBumps,
      };
      const updatedMap: CompletedLevelsMap = {
        ...completedRef.current,
        [currentLevel.id]: newRecord,
      };

      setCompletedLevels(updatedMap);
      try {
        localStorage.setItem(STORAGE_KEY_COMPLETED, JSON.stringify(updatedMap));
      } catch {
        // LocalStorage fallback
      }

      if (authUser) {
        const queued = enqueuePendingSyncId(authUser.uid, currentLevel.id);
        setPendingSyncCount(queued.length);
        if (typeof navigator === 'undefined' || navigator.onLine) {
          void saveLevelRecordCloud(
            authUser,
            displayName,
            photoUrl,
            currentLevel.id,
            newRecord,
            updatedMap
          )
            .then(() => {
              const remaining = removeSyncedIdsFromQueue(authUser.uid, [currentLevel.id]);
              setPendingSyncCount(remaining.length);
            })
            .catch((err) => {
              if (!isNetworkOfflineError(err)) {
                console.error('Cloud record save failed:', err);
              }
            });
        }
      }

      const victoryTimer = setTimeout(() => {
        setIsVictoryOpen(true);
      }, 720);

      return () => clearTimeout(victoryTimer);
    }
  }, [
    activeArrows.length,
    clearedByGoldenKey,
    view,
    isVictoryOpen,
    isGameOverOpen,
    moves,
    currentLevel.id,
    currentLevel.arrows.length,
    blockedCount,
    authUser,
    displayName,
    photoUrl,
  ]);

  const handleArrowEscape = useCallback((arrow: ArrowPath, burstArrows: ArrowPath[] = []) => {
    const batch = [arrow, ...burstArrows];
    const batchIds = new Set(batch.map((a) => a.id));
    const hitGoldenKey = batch.some((a) => a.specialType === 'golden_key');

    setActiveArrows((prev) => prev.filter((a) => !batchIds.has(a.id)));
    setMoves((m) => m + 1);
    setHintArrowId((cur) => (cur && batchIds.has(cur) ? null : cur));
    setShowGuideline(false);
    try {
      localStorage.setItem('amazego_grid_lines_enabled', 'false');
    } catch {
      // Fallback
    }

    if (hitGoldenKey) {
      setClearedByGoldenKey(true);
    }
  }, []);

  const handleArrowBlocked = useCallback(
    (_arrow: ArrowPath, _blockerId?: string, impactDurationMs?: number) => {
      setBlockedCount((b) => b + 1);
      setMoves((m) => m + 1);

      if (!effectiveZenMode) {
        setHearts((h) => {
          const nextHearts = Math.max(0, h - 1);
          if (nextHearts <= 0) {
            if (gameOverTimerRef.current) clearTimeout(gameOverTimerRef.current);
            const waitMs = Math.max(640, (impactDurationMs ?? 560) + 160);
            gameOverTimerRef.current = setTimeout(() => {
              gameOverTimerRef.current = null;
              setIsGameOverOpen(true);
            }, waitMs);
            return 0;
          }
          return nextHearts;
        });
      }
    },
    [effectiveZenMode]
  );

  const handleHint = () => {
    if (hintsRemaining <= 0 || activeArrows.length === 0) return;
    const escapable = getEscapableArrows(
      currentLevel.width,
      currentLevel.height,
      activeArrows
    );
    const { allowed, nextRemaining } = consumeHintAllowance(
      hintsRemaining,
      escapable.length > 0
    );
    if (!allowed) return;

    const target = escapable.find((a) => a.id !== hintArrowId) || escapable[0];
    setHintsRemaining(nextRemaining);
    setHintArrowId(target.id);
    amazeGoAudio.playHint();

    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => {
      hintTimerRef.current = null;
      setHintArrowId((cur) => (cur === target.id ? null : cur));
    }, 3800);
  };

  const handleToggleMute = () => {
    const muted = amazeGoAudio.toggleMute();
    setIsMuted(muted);
    if (!muted) {
      amazeGoAudio.playClick();
    }
  };

  const handleToggleVibration = () => {
    const next = !vibrationEnabled;
    amazeGoAudio.setVibrationEnabled(next);
    setVibrationEnabled(next);
    if (next) amazeGoAudio.vibrate(14);
  };

  const handleToggleMusic = () => {
    const next = !musicEnabled;
    amazeGoAudio.setMusicEnabled(next);
    setMusicEnabled(next);
  };

  const handleToggleGuideline = () => {
    setShowGuideline((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('amazego_grid_lines_enabled', String(next));
      } catch {
        // Fallback
      }
      return next;
    });
  };

  const handleToggleZenMode = () => {
    if (!canPlayUnlimited) {
      setUnlimitedNotice(
        authUser
          ? 'Ask Admin to enable Unlimited Mode for your account.'
          : 'Sign in with Google Sync to check Unlimited Mode permission.'
      );
      if (unlimitedNoticeTimerRef.current) {
        clearTimeout(unlimitedNoticeTimerRef.current);
      }
      unlimitedNoticeTimerRef.current = setTimeout(() => {
        setUnlimitedNotice(null);
      }, 3800);
      return;
    }
    setUnlimitedNotice(null);
    setIsZenMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('amazego_zen_mode', String(next));
      } catch {
        // Fallback
      }
      return next;
    });
  };

  const handleNextLevel = () => {
    const nextId = currentLevel.id < TOTAL_LEVELS ? currentLevel.id + 1 : 1;
    const updatedMax = computeHighestUnlockedLevel(completedLevels, isAdmin);
    loadLevel(nextId, updatedMax, isAdmin);
  };

  const handleRetry = () => {
    setActiveArrows([...currentLevel.arrows]);
    setHintsRemaining(MAX_HINTS_PER_LEVEL);
    setMoves(0);
    setBlockedCount(0);
    setHearts(currentLevel.maxHearts);
    setClearedByGoldenKey(false);
    setHintArrowId(null);
    setIsVictoryOpen(false);
    setIsGameOverOpen(false);
    setTimeSeconds(0);
    resetRoundCounters();
  };

  const modalsLayer = (
    <>
      {isLevelSelectOpen && (
        <AmazeGoLevelSelect
          currentLevelId={currentLevel.id}
          highestUnlockedLevel={highestUnlockedLevel}
          isAdmin={isAdmin}
          completedLevels={completedLevels}
          onSelectLevel={(id) => {
            loadLevel(id);
            setView('playing');
          }}
          onClose={() => setIsLevelSelectOpen(false)}
        />
      )}

      <PlayerAuthProfileModal
        isOpen={isProfileOpen}
        isSignedIn={!!authUser}
        isAdmin={isAdmin}
        canPlayUnlimited={canPlayUnlimited}
        isAuthLoading={isAuthLoading}
        email={authUser?.email || null}
        displayName={displayName}
        photoUrl={photoUrl}
        completedCount={completedCount}
        highestUnlockedLevel={highestUnlockedLevel}
        completedLevels={completedLevels}
        authError={authError}
        pendingSyncCount={pendingSyncCount}
        isSyncingNow={isSyncingNow}
        syncMessage={syncMessage}
        onGoogleLogin={() => void handleGoogleLogin()}
        onSyncNow={() => void handleSyncNow()}
        onSignOut={() => void handleSignOut()}
        onOpenAdminPanel={() => setIsAdminPanelOpen(true)}
        onSaveProfile={handleSaveProfile}
        onImportBackup={handleImportBackup}
        onClose={() => {
          setSyncMessage(null);
          setIsProfileOpen(false);
        }}
      />

      <AdminUsersModal
        isOpen={isAdminPanelOpen}
        isAdmin={isAdmin}
        currentUid={authUser?.uid || null}
        onClose={() => setIsAdminPanelOpen(false)}
      />

      <RecordsLeaderboardModal
        isOpen={isRecordsOpen}
        displayName={displayName}
        completedLevels={completedLevels}
        onClose={() => setIsRecordsOpen(false)}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        soundEnabled={!isMuted}
        vibrationEnabled={vibrationEnabled}
        musicEnabled={musicEnabled}
        guidelineEnabled={showGuideline}
        soundPreset={soundPreset}
        musicTrack={musicTrack}
        customArrowColor={customArrowColor}
        isSignedIn={!!authUser}
        isAdmin={isAdmin}
        displayName={displayName}
        onToggleSound={handleToggleMute}
        onToggleVibration={handleToggleVibration}
        onToggleMusic={handleToggleMusic}
        onToggleGuideline={handleToggleGuideline}
        onChangeMusicTrack={(track) => {
          amazeGoAudio.setMusicTrack(track, true);
          setMusicTrack(track);
          setMusicEnabled(true);
        }}
        onSelectArrowColor={(clr) => setCustomArrowColor(clr)}
        onOpenSoundPicker={() => setIsSoundPickerOpen(true)}
        onOpenLevelSelect={() => setIsLevelSelectOpen(true)}
        onOpenProfile={() => setIsProfileOpen(true)}
        onOpenAdminPanel={() => setIsAdminPanelOpen(true)}
        onClose={() => setIsSettingsOpen(false)}
      />

      <SoundPickerModal
        isOpen={isSoundPickerOpen}
        selectedPreset={soundPreset}
        onSelectPreset={(preset) => {
          amazeGoAudio.setPreset(preset);
          setSoundPreset(preset);
          setIsMuted(false);
        }}
        onClose={() => setIsSoundPickerOpen(false)}
      />
    </>
  );

  if (view === 'splash') {
    return <BrainFasterSplashScreen onDone={() => setView('title')} />;
  }

  if (view === 'title') {
    return (
      <>
        <AmazeGoTitleScreen
          currentLevelId={currentLevel.id}
          highestUnlockedLevel={highestUnlockedLevel}
          completedCount={completedCount}
          isSignedIn={!!authUser}
          isAdmin={isAdmin}
          canPlayUnlimited={canPlayUnlimited}
          unlimitedNotice={unlimitedNotice}
          displayName={displayName}
          photoUrl={photoUrl}
          onStartLevel={(lvlId) => {
            loadLevel(lvlId);
            setView('playing');
          }}
          onOpenLevelSelect={() => setIsLevelSelectOpen(true)}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenRecords={() => setIsRecordsOpen(true)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onOpenAdminPanel={() => setIsAdminPanelOpen(true)}
          isZenMode={effectiveZenMode}
          onToggleZenMode={handleToggleZenMode}
        />
        {modalsLayer}
      </>
    );
  }

  return (
    <div
      className={`h-dvh w-screen flex flex-col justify-between text-[#5c4b37] overflow-hidden transition-colors duration-300 ${
        currentLevel.isAnimatedShowcase ? 'bg-[#edf6ef]' : 'bg-[#f6eedb]'
      }`}
    >
      <AmazeGoHUD
        level={currentLevel}
        totalArrows={currentLevel.arrows.length}
        remainingArrows={activeArrows.length}
        hearts={hearts}
        maxHearts={currentLevel.maxHearts}
        hintsRemaining={hintsRemaining}
        showGuideline={showGuideline}
        isZenMode={effectiveZenMode}
        completedCount={completedCount}
        displayName={displayName}
        photoUrl={photoUrl}
        onBackToTitle={() => {
          amazeGoAudio.playClick();
          setView('title');
        }}
        onOpenProfile={() => setIsProfileOpen(true)}
        onOpenRecords={() => setIsRecordsOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onToggleGuideline={handleToggleGuideline}
        onHint={handleHint}
      />

      <main className="relative flex-1 min-h-0 flex items-center justify-center w-full">
        <AmazeGoBoard
          level={currentLevel}
          activeArrows={activeArrows}
          customArrowColor={customArrowColor}
          hintArrowId={hintArrowId}
          showGuideline={showGuideline}
          boardResetNonce={boardResetNonce}
          isInteractionLocked={(!effectiveZenMode && hearts <= 0) || clearedByGoldenKey}
          onArrowEscape={handleArrowEscape}
          onArrowBlocked={handleArrowBlocked}
        />
      </main>

      {showShowcaseIntro && currentLevel.isAnimatedShowcase && (
        <AmazeGoShowcaseIntro
          level={currentLevel}
          onComplete={() => setShowShowcaseIntro(false)}
        />
      )}

      {modalsLayer}

      {isVictoryOpen && (
        <AmazeGoVictory
          level={currentLevel}
          moves={moves}
          blockedCount={blockedCount}
          timeSeconds={timeSeconds}
          completedCount={completedCount}
          clearedByGoldenKey={clearedByGoldenKey}
          onNextLevel={handleNextLevel}
          onReplay={handleRetry}
          onOpenLevelSelect={() => {
            setIsVictoryOpen(false);
            setIsLevelSelectOpen(true);
          }}
          onOpenRecords={() => {
            setIsVictoryOpen(false);
            setIsRecordsOpen(true);
          }}
        />
      )}

      {isGameOverOpen && (
        <AmazeGoGameOver
          level={currentLevel}
          canPlayUnlimited={canPlayUnlimited}
          onRetry={handleRetry}
          onSwitchToZen={() => {
            if (!canPlayUnlimited) return;
            setIsZenMode(true);
            try {
              localStorage.setItem('amazego_zen_mode', 'true');
            } catch {
              // Fallback
            }
            setHearts(currentLevel.maxHearts);
            setIsGameOverOpen(false);
          }}
          onOpenLevelSelect={() => {
            setIsGameOverOpen(false);
            setIsLevelSelectOpen(true);
          }}
        />
      )}
    </div>
  );
}
