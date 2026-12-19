import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  Users,
  ShieldCheck,
  Infinity as InfinityIcon,
  RefreshCw,
  Search,
  Lock,
} from 'lucide-react';
import {
  AdminPlayerRow,
  TOTAL_GAME_LEVELS,
  isAdminEmail,
} from '../game/playerProgression';
import {
  isNetworkOfflineError,
  listAllUsersForAdmin,
  setUserUnlimitedPermission,
} from '../firebase';
import { amazeGoAudio } from '../game/amazeGoAudio';

interface AdminUsersModalProps {
  isOpen: boolean;
  isAdmin: boolean;
  currentUid: string | null;
  onClose: () => void;
}

export const AdminUsersModal: React.FC<AdminUsersModalProps> = ({
  isOpen,
  isAdmin,
  currentUid,
  onClose,
}) => {
  const [users, setUsers] = useState<AdminPlayerRow[]>([]);
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const rows = await listAllUsersForAdmin();
      setUsers(rows);
    } catch (err) {
      setErrorMsg(
        isNetworkOfflineError(err)
          ? 'You are offline. Connect to load synced users.'
          : 'Could not load users right now.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isOpen && isAdmin) {
      void loadUsers();
    }
  }, [isOpen, isAdmin, loadUsers]);

  if (!isOpen || !isAdmin) return null;

  const handleTogglePermission = async (row: AdminPlayerRow) => {
    const nextAllowed = !row.unlimitedModeAllowed;
    setUpdatingUid(row.uid);
    setErrorMsg(null);
    try {
      amazeGoAudio.playClick();
      await setUserUnlimitedPermission(row.uid, nextAllowed);
      setUsers((prev) =>
        prev.map((u) =>
          u.uid === row.uid ? { ...u, unlimitedModeAllowed: nextAllowed } : u
        )
      );
    } catch (err) {
      setErrorMsg(
        isNetworkOfflineError(err)
          ? 'You are offline. Permission could not be updated.'
          : 'Failed to update permission.'
      );
    } finally {
      setUpdatingUid(null);
    }
  };

  const queryText = search.trim().toLowerCase();
  const filteredUsers = users.filter((u) => {
    if (!queryText) return true;
    return (
      u.displayName.toLowerCase().includes(queryText) ||
      u.email.toLowerCase().includes(queryText)
    );
  });

  const allowedCount = users.filter(
    (u) => isAdminEmail(u.email) || u.unlimitedModeAllowed
  ).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Admin Users & Permissions"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg bg-[#fbf6ea] text-[#5c4b37] rounded-3xl p-5 sm:p-6 shadow-2xl border border-[#e0d2b8] flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-[#e6d9c0]">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-700" />
            <div>
              <h2 className="text-lg font-black text-[#3f3122] leading-tight">
                Admin: Sync &amp; Permissions
              </h2>
              <p className="text-[11px] font-semibold text-[#8c7a64]">
                {users.length} synced &bull; {allowedCount} Unlimited allowed
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                amazeGoAudio.playClick();
                void loadUsers();
              }}
              disabled={isLoading}
              className="p-2 rounded-2xl bg-[#efe4ce] text-[#6b563c] hover:bg-[#e5d5b7] active:scale-95 transition-all disabled:opacity-50"
              aria-label="Refresh users"
              title="Refresh users"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                amazeGoAudio.playClick();
                onClose();
              }}
              className="p-2 rounded-2xl bg-[#efe4ce] text-[#6b563c] hover:bg-[#e5d5b7] active:scale-95 transition-all"
              aria-label="Close Admin Panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative mt-3">
          <Search className="w-4 h-4 text-[#8c7a64] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by player name or email..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white border border-[#d9c7a7] text-xs font-semibold text-[#3f3122] focus:outline-none focus:border-emerald-700"
          />
        </div>

        {errorMsg && (
          <p className="mt-2.5 text-[11px] font-bold text-[#7c4a1d] bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-center">
            {errorMsg}
          </p>
        )}

        {/* User List */}
        <div className="flex-1 overflow-y-auto mt-3 space-y-2 pr-1">
          {isLoading && users.length === 0 ? (
            <p className="text-center text-xs font-semibold text-[#8c7a64] py-8">
              Loading synced accounts...
            </p>
          ) : filteredUsers.length === 0 ? (
            <p className="text-center text-xs font-semibold text-[#8c7a64] py-8">
              No synced players found.
            </p>
          ) : (
            filteredUsers.map((row) => {
              const rowIsAdmin = isAdminEmail(row.email);
              const isSelf = row.uid === currentUid;
              const isBusy = updatingUid === row.uid;
              return (
                <div
                  key={row.uid}
                  className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white/85 border border-[#e3d4b8]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {row.photoUrl ? (
                      <img
                        src={row.photoUrl}
                        alt={row.displayName}
                        className="w-9 h-9 rounded-xl object-cover border border-[#d9c7a7] shrink-0"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-xl bg-[#efe4ce] flex items-center justify-center text-sm font-black text-[#6b563c] shrink-0">
                        {row.displayName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-extrabold text-[#3f3122] truncate">
                          {row.displayName}
                          {isSelf ? ' (You)' : ''}
                        </span>
                        {rowIsAdmin && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-600/15 text-emerald-800 text-[9px] font-black shrink-0">
                            <ShieldCheck className="w-2.5 h-2.5" />
                            Admin
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] font-medium text-[#8c7a64] truncate">
                        {row.email || 'No email'}
                      </p>
                      <p className="text-[10px] font-bold text-[#6b563c] mt-0.5">
                        {row.completedCount}/{TOTAL_GAME_LEVELS} cleared &bull; {row.totalStars} ★
                      </p>
                    </div>
                  </div>

                  {rowIsAdmin ? (
                    <span className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black flex items-center gap-1 shrink-0">
                      <InfinityIcon className="w-3.5 h-3.5" />
                      Always On
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTogglePermission(row)}
                      className={`px-3 py-1.5 rounded-xl text-[10px] font-extrabold flex items-center gap-1 transition-all active:scale-95 shrink-0 disabled:opacity-50 ${
                        row.unlimitedModeAllowed
                          ? 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm'
                          : 'bg-[#efe4ce] hover:bg-[#e5d5b7] text-[#5c4b37]'
                      }`}
                    >
                      {row.unlimitedModeAllowed ? (
                        <>
                          <InfinityIcon className="w-3.5 h-3.5" />
                          <span>{isBusy ? 'Saving...' : 'Allowed'}</span>
                        </>
                      ) : (
                        <>
                          <Lock className="w-3 h-3" />
                          <span>{isBusy ? 'Saving...' : 'Grant'}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
