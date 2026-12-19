import React from 'react';
import { X, Trophy, Clock, Star, Award } from 'lucide-react';
import {
  CompletedLevelsMap,
  TOTAL_GAME_LEVELS,
  formatDurationShort,
  getRankTier,
} from '../game/playerProgression';
import { amazeGoAudio } from '../game/amazeGoAudio';

interface RecordsLeaderboardModalProps {
  isOpen: boolean;
  displayName: string;
  completedLevels: CompletedLevelsMap;
  onClose: () => void;
}

export const RecordsLeaderboardModal: React.FC<RecordsLeaderboardModalProps> = ({
  isOpen,
  displayName,
  completedLevels,
  onClose,
}) => {
  if (!isOpen) return null;

  const myHistoryList = Object.entries(completedLevels)
    .map(([idStr, rec]) => ({
      levelId: Number(idStr),
      ...rec,
    }))
    .sort((a, b) => a.levelId - b.levelId);

  const totalStars = myHistoryList.reduce(
    (sum, item) => sum + Math.min(3, Math.max(1, item.stars || 1)),
    0
  );
  const totalTimeSeconds = myHistoryList.reduce(
    (sum, item) => sum + Math.max(0, item.bestTimeSeconds || 0),
    0
  );
  const tier = getRankTier(myHistoryList.length);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="My Records"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg bg-[#fbf6ea] text-[#5c4b37] rounded-3xl p-4 sm:p-6 shadow-2xl border border-[#e0d2b8] flex flex-col max-h-[88vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#e6d9c0]">
          <div className="flex items-center gap-2 min-w-0">
            <Trophy className="w-5 h-5 text-amber-600 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-black text-[#3f3122] truncate">
                My Records
              </h2>
              <p className="text-[11px] font-semibold text-[#8c7a64] truncate">
                {displayName} &bull; Saved offline on this device
              </p>
            </div>
          </div>

          <button
            onClick={() => {
              amazeGoAudio.playClick();
              onClose();
            }}
            className="p-2 rounded-2xl bg-[#efe4ce] text-[#6b563c] hover:bg-[#e5d5b7] active:scale-95 transition-all shrink-0"
            aria-label="Close Records"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-3 gap-2 py-3">
          <div className="p-2.5 rounded-2xl bg-white/85 border border-[#e5d8be] text-center">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#8c7a64]">
              Cleared
            </p>
            <p className="text-base font-black text-[#3f3122] mt-0.5">
              {myHistoryList.length}/{TOTAL_GAME_LEVELS}
            </p>
          </div>
          <div className="p-2.5 rounded-2xl bg-white/85 border border-[#e5d8be] text-center">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#8c7a64] flex items-center justify-center gap-1">
              <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
              Stars
            </p>
            <p className="text-base font-black text-[#3f3122] mt-0.5">
              {totalStars}
            </p>
          </div>
          <div className="p-2.5 rounded-2xl bg-white/85 border border-[#e5d8be] text-center">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#8c7a64] flex items-center justify-center gap-1">
              <Award className="w-3 h-3 text-[#1d4ed8]" />
              Rank
            </p>
            <p className="text-base font-black text-[#3f3122] mt-0.5">
              {tier.name}
            </p>
          </div>
        </div>

        {totalTimeSeconds > 0 && (
          <div className="mb-2 px-3 py-1.5 rounded-xl bg-[#efe4ce]/80 text-[11px] font-bold text-[#5c4b37] flex items-center justify-between">
            <span>Total Best Clear Time</span>
            <span className="inline-flex items-center gap-1 font-black">
              <Clock className="w-3.5 h-3.5" />
              {formatDurationShort(totalTimeSeconds)}
            </span>
          </div>
        )}

        {/* Per-Level History */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden space-y-2 pr-0.5">
          {myHistoryList.length === 0 ? (
            <p className="text-center py-8 text-xs font-bold text-[#8c7a64]">
              You haven&apos;t cleared any levels yet. Start from Level 1!
            </p>
          ) : (
            myHistoryList.map((item) => (
              <div
                key={item.levelId}
                className="flex items-center justify-between p-3 rounded-2xl bg-white/85 border border-[#e5d8be]"
              >
                <div>
                  <span className="text-xs font-black text-[#3f3122]">
                    Level {item.levelId}
                  </span>
                  <p className="text-[10px] font-bold text-[#8c7a64]">
                    <span className="text-amber-500">{'★'.repeat(item.stars)}</span> &bull;{' '}
                    {item.bestMoves} moves
                  </p>
                </div>
                <div className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#efe4ce] text-[#5c4b37] font-black text-xs">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{formatDurationShort(item.bestTimeSeconds || 0)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
