import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Camera,
  Check,
  Award,
  User as UserIcon,
  Download,
  Upload,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Users,
  Infinity as InfinityIcon,
} from 'lucide-react';
import {
  CompletedLevelsMap,
  RANK_TIERS,
  TOTAL_GAME_LEVELS,
  getRankTier,
} from '../game/playerProgression';
import { amazeGoAudio } from '../game/amazeGoAudio';

interface PlayerAuthProfileModalProps {
  isOpen: boolean;
  isSignedIn: boolean;
  isAdmin: boolean;
  canPlayUnlimited: boolean;
  isAuthLoading: boolean;
  email: string | null;
  displayName: string;
  photoUrl: string;
  completedCount: number;
  highestUnlockedLevel: number;
  completedLevels: CompletedLevelsMap;
  authError: string | null;
  pendingSyncCount: number;
  isSyncingNow: boolean;
  syncMessage: string | null;
  onGoogleLogin: () => void;
  onSyncNow: () => void;
  onSignOut: () => void;
  onOpenAdminPanel: () => void;
  onSaveProfile: (name: string, photoUrl: string) => void;
  onImportBackup: (data: {
    displayName?: string;
    photoUrl?: string;
    completedLevels: CompletedLevelsMap;
  }) => void;
  onClose: () => void;
}

async function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable'));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        let quality = 0.78;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 72000 && quality > 0.35) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export const PlayerAuthProfileModal: React.FC<PlayerAuthProfileModalProps> = ({
  isOpen,
  isSignedIn,
  isAdmin,
  canPlayUnlimited,
  isAuthLoading,
  email,
  displayName,
  photoUrl,
  completedCount,
  highestUnlockedLevel,
  completedLevels,
  authError,
  pendingSyncCount,
  isSyncingNow,
  syncMessage,
  onGoogleLogin,
  onSyncNow,
  onSignOut,
  onOpenAdminPanel,
  onSaveProfile,
  onImportBackup,
  onClose,
}) => {
  const [draftName, setDraftName] = useState(displayName);
  const [draftPhoto, setDraftPhoto] = useState(photoUrl);
  const [savedNotice, setSavedNotice] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setDraftName(displayName);
      setDraftPhoto(photoUrl);
      setLocalError(null);
      setSavedNotice(false);
      setBackupNotice(null);
    }
  }, [isOpen, displayName, photoUrl]);

  if (!isOpen) return null;

  const tier = getRankTier(completedCount);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLocalError(null);
    try {
      const compressed = await compressAvatarFile(file);
      setDraftPhoto(compressed);
      amazeGoAudio.playClick();
    } catch {
      setLocalError('Could not process the image. Please choose a smaller photo.');
    }
  };

  const handleSubmitProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftName.trim();
    if (!cleaned) {
      setLocalError('Please enter your name.');
      return;
    }
    setLocalError(null);
    amazeGoAudio.playClick();
    onSaveProfile(cleaned.slice(0, 50), draftPhoto);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleExportBackup = () => {
    amazeGoAudio.playClick();
    setLocalError(null);
    try {
      const payload = {
        app: 'Brain Faster',
        version: 1,
        exportedAt: new Date().toISOString(),
        displayName: draftName.trim() || displayName,
        photoUrl: draftPhoto,
        completedLevels,
      };
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'brain-faster-backup.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBackupNotice('Backup file saved to your device.');
    } catch {
      setLocalError('Could not create backup file on this device.');
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalError(null);
    setBackupNotice(null);
    const reader = new FileReader();
    reader.onerror = () => setLocalError('Could not read the backup file.');
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as {
          displayName?: unknown;
          photoUrl?: unknown;
          completedLevels?: unknown;
        };
        if (!parsed || typeof parsed.completedLevels !== 'object' || !parsed.completedLevels) {
          setLocalError('Invalid backup file.');
          return;
        }
        const safeMap: CompletedLevelsMap = {};
        for (const [k, v] of Object.entries(parsed.completedLevels as Record<string, unknown>)) {
          const lvlId = Math.floor(Number(k));
          if (!Number.isFinite(lvlId) || lvlId < 1 || lvlId > TOTAL_GAME_LEVELS) continue;
          if (!v || typeof v !== 'object') continue;
          const rec = v as Record<string, unknown>;
          safeMap[lvlId] = {
            stars: Math.min(3, Math.max(1, Math.floor(Number(rec.stars) || 1))),
            bestMoves: Math.min(10000, Math.max(1, Math.floor(Number(rec.bestMoves) || 1))),
            bestTimeSeconds: Math.min(86400, Math.max(0, Math.floor(Number(rec.bestTimeSeconds) || 0))),
            minBumps: Math.min(1000, Math.max(0, Math.floor(Number(rec.minBumps) || 0))),
          };
        }
        const nextName =
          typeof parsed.displayName === 'string' && parsed.displayName.trim()
            ? parsed.displayName.trim().slice(0, 50)
            : undefined;
        const nextPhoto =
          typeof parsed.photoUrl === 'string' && parsed.photoUrl.length <= 80000
            ? parsed.photoUrl
            : undefined;
        onImportBackup({
          displayName: nextName,
          photoUrl: nextPhoto,
          completedLevels: safeMap,
        });
        if (nextName) setDraftName(nextName);
        if (nextPhoto !== undefined) setDraftPhoto(nextPhoto);
        amazeGoAudio.playPraise();
        setBackupNotice(`Restored ${Object.keys(safeMap).length} cleared level(s)!`);
      } catch {
        setLocalError('Could not restore backup file.');
      }
    };
    reader.readAsText(file);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Player Profile"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md bg-[#fbf6ea] text-[#5c4b37] rounded-3xl p-5 sm:p-6 shadow-2xl border border-[#e0d2b8] max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-[#e6d9c0]">
          <div className="flex items-center gap-2">
            <UserIcon className="w-5 h-5 text-[#1d4ed8]" />
            <h2 className="text-lg font-black text-[#3f3122]">
              Player Profile &amp; Rank
            </h2>
          </div>
          <button
            onClick={() => {
              amazeGoAudio.playClick();
              onClose();
            }}
            className="p-2 rounded-2xl bg-[#efe4ce] text-[#6b563c] hover:bg-[#e5d5b7] active:scale-95 transition-all"
            aria-label="Close Profile"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="pt-4 space-y-4">
          {/* Avatar & Rank Info */}
          <div className="flex items-center gap-4">
            <div className="relative shrink-0">
              {draftPhoto ? (
                <img
                  src={draftPhoto}
                  alt={draftName || 'Player Avatar'}
                  className="w-18 h-18 rounded-2xl object-cover border-2 border-[#d4c09e] shadow-sm"
                />
              ) : (
                <div className="w-18 h-18 rounded-2xl bg-[#efe4ce] border-2 border-[#d4c09e] flex items-center justify-center text-2xl font-black text-[#6b563c]">
                  {(draftName || 'P').slice(0, 1).toUpperCase()}
                </div>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="absolute -bottom-1.5 -right-1.5 p-1.5 rounded-xl bg-[#1d4ed8] text-white shadow-md hover:bg-[#1e40af] active:scale-95 transition-all"
                title="Change Profile Picture"
                aria-label="Upload Profile Picture"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoChange}
                className="hidden"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-black text-[#3f3122] truncate block">
                  {displayName}
                </span>
                {isAdmin && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-600/15 text-emerald-800 text-[9px] font-black shrink-0">
                    <ShieldCheck className="w-2.5 h-2.5" />
                    Admin
                  </span>
                )}
              </div>
              <p className="text-[11px] font-semibold text-[#8c7a64] mt-0.5 truncate">
                {isSignedIn ? (email || 'Google Synced') : 'Offline Profile • Sync optional'}
              </p>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border"
                  style={{
                    backgroundColor: tier.badgeBg,
                    color: tier.badgeText,
                    borderColor: tier.badgeBorder,
                  }}
                >
                  <Award className="w-3 h-3" />
                  {tier.name} ({tier.index + 1}/7)
                </span>
                <span className="text-[11px] font-bold text-[#7c6951]">
                  Unlocked: {highestUnlockedLevel}/{TOTAL_GAME_LEVELS}
                </span>
              </div>
            </div>
          </div>

          {/* Editable Name & Photo */}
          <form
            onSubmit={handleSubmitProfile}
            className="space-y-3 bg-[#f3e9d3] p-3.5 rounded-2xl border border-[#e3d4b8]"
          >
            <div>
              <label className="block text-[11px] font-extrabold uppercase tracking-wider text-[#7a664c] mb-1">
                Player Name
              </label>
              <input
                type="text"
                maxLength={50}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="Enter your name"
                className="w-full px-3 py-2 rounded-xl bg-white border border-[#d9c7a7] text-sm font-bold text-[#3f3122] focus:outline-none focus:border-[#1d4ed8]"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-2 rounded-xl bg-white hover:bg-[#faf5ea] border border-[#d9c7a7] text-xs font-bold text-[#5c4b37] flex items-center gap-1.5 active:scale-95 transition-all"
              >
                <Camera className="w-3.5 h-3.5 text-[#1d4ed8]" />
                <span>Add Photo</span>
              </button>

              <button
                type="submit"
                className="ml-auto px-4 py-2 rounded-xl bg-[#1d4ed8] hover:bg-[#1e40af] text-white text-xs font-extrabold flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{savedNotice ? 'Saved!' : 'Save'}</span>
              </button>
            </div>

            {localError && (
              <p className="text-[11px] font-bold text-rose-700">{localError}</p>
            )}
          </form>

          {/* Google Sync & Permissions (Optional) */}
          <div className="bg-white/85 p-3.5 rounded-2xl border border-[#e3d4b8] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#7a664c]">
                Google Sync &amp; Permissions
              </p>
              {isSignedIn && (
                <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#efe4ce] text-[#5c4b37]">
                  <InfinityIcon className="w-3 h-3 text-teal-700" />
                  {canPlayUnlimited ? 'Unlimited Allowed' : 'Standard Mode'}
                </span>
              )}
            </div>

            {isSignedIn ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={isSyncingNow}
                    onClick={() => {
                      amazeGoAudio.playClick();
                      onSyncNow();
                    }}
                    className="flex-1 py-2 px-3 rounded-xl bg-[#1d4ed8] hover:bg-[#1e40af] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-all disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncingNow ? 'animate-spin' : ''}`} />
                    <span>
                      {isSyncingNow
                        ? 'Syncing...'
                        : pendingSyncCount > 0
                        ? `Sync Now (${pendingSyncCount})`
                        : 'Sync Now'}
                    </span>
                  </button>

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        amazeGoAudio.playClick();
                        onClose();
                        onOpenAdminPanel();
                      }}
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Admin Panel</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      amazeGoAudio.playClick();
                      onSignOut();
                    }}
                    className="py-2 px-3 rounded-xl bg-[#efe4ce] hover:bg-[#e5d5b7] text-[#5c4b37] text-xs font-extrabold flex items-center justify-center gap-1 active:scale-95 transition-all"
                    aria-label="Sign out"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Out</span>
                  </button>
                </div>

                {syncMessage && (
                  <p className="text-[11px] font-bold text-[#0c7b88] text-center">
                    {syncMessage}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-[11px] font-medium text-[#8c7a64]">
                  Play offline anytime. Sign in with Google only to sync progress across devices or unlock Admin permissions.
                </p>
                <button
                  type="button"
                  disabled={isAuthLoading}
                  onClick={() => {
                    amazeGoAudio.playClick();
                    onGoogleLogin();
                  }}
                  className="w-full py-2.5 px-4 rounded-xl bg-[#18181b] hover:bg-[#27272a] text-white text-xs font-extrabold flex items-center justify-center gap-2 active:scale-95 transition-all disabled:opacity-60"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>{isAuthLoading ? 'Connecting...' : 'Sign in with Google'}</span>
                </button>
              </div>
            )}

            {authError && (
              <p className="text-[11px] font-semibold text-[#7c4a1d] bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                {authError}
              </p>
            )}
          </div>

          {/* Offline Backup & Restore */}
          <div className="bg-white/80 p-3.5 rounded-2xl border border-[#e3d4b8] space-y-2.5">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#7a664c]">
                Offline Progress Backup
              </p>
              <p className="text-[11px] font-medium text-[#8c7a64] mt-0.5">
                Save a backup file before reinstalling or changing phones, then restore anytime offline.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleExportBackup}
                className="py-2.5 px-3 rounded-xl bg-[#efe4ce] hover:bg-[#e5d5b7] text-[#3f3122] text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Save Backup</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  amazeGoAudio.playClick();
                  backupInputRef.current?.click();
                }}
                className="py-2.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Restore Backup</span>
              </button>
              <input
                ref={backupInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>
            {backupNotice && (
              <p className="text-[11px] font-bold text-emerald-700 text-center">
                {backupNotice}
              </p>
            )}
          </div>

          {/* 7 Rank Tiers Ladder */}
          <div className="bg-white/75 p-3 rounded-2xl border border-[#e3d4b8]">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#7a664c] mb-2">
              7 Game Ranks (Bronze &rarr; Crown)
            </p>
            <div className="grid grid-cols-7 gap-1">
              {RANK_TIERS.map((t) => {
                const unlocked = completedCount >= t.minCompleted;
                const isCurrent = t.index === tier.index;
                return (
                  <div
                    key={t.name}
                    className={`flex flex-col items-center p-1.5 rounded-xl border text-center transition-all ${
                      isCurrent ? 'ring-2 ring-offset-1 ring-[#1d4ed8]' : ''
                    } ${unlocked ? 'opacity-100' : 'opacity-45 grayscale'}`}
                    style={{
                      backgroundColor: t.badgeBg,
                      borderColor: t.badgeBorder,
                      color: t.badgeText,
                    }}
                    title={`${t.name}: ${t.minCompleted}+ Levels`}
                  >
                    <span className="text-[9px] font-black leading-tight">{t.name}</span>
                    <span className="text-[8px] font-bold mt-0.5">{t.minCompleted}+</span>
                  </div>
                );
              })}
            </div>
            {tier.nextTier && (
              <p className="text-[10px] font-bold text-[#8c7a64] mt-2 text-center">
                Clear {tier.levelsToNext} more {tier.levelsToNext === 1 ? 'level' : 'levels'} to unlock <strong>{tier.nextTier.name}</strong> rank!
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
