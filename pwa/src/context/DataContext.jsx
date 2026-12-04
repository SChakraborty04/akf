import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { processRepaymentWaterfall } from '../utils/calculations';
import { getLocalTodayYMD, getCycleEndState } from '../utils/dates';
import { api } from '../api/client';
import { useAuth } from './AuthContext';

const isNetworkFailure = (err) =>
  !err?.status &&
  (err?.name === 'AbortError' ||
    err?.message?.includes('Failed to fetch') ||
    err?.message?.includes('NetworkError') ||
    !navigator.onLine ||
    err instanceof TypeError);

const DataContext = createContext();

const CACHE_KEY_PREFIX = 'lakshi_shg_data_v2_';

const isUUID = (str) =>
  typeof str === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

export const DEFAULT_LOAN_SHAPES = [
  { id: 'pentagon', code: 'pentagon', name: 'Pentagon', symbol: 'pentagon', value: 500, color: '#0d9488' },
  { id: 'circle', code: 'circle', name: 'Circle', symbol: 'circle', value: 1000, color: '#2563eb' },
  { id: 'triangle', code: 'triangle', name: 'Triangle', symbol: 'triangle', value: 3000, color: '#d97706' },
  { id: 'star', code: 'star', name: 'Star', symbol: 'star', value: 5000, color: '#7c3aed' },
  { id: 'sun', code: 'sun', name: 'Sun', symbol: 'sun', value: 10000, color: '#ea580c' },
];

export const EMPTY_GROUP_DATA = {
  groupProfile: {
    id: '',
    name: 'SHG Group',
    hindiName: 'स्वयं सहायता समूह',
    district: '',
    block: '',
    panchayat: '',
    formationDate: '',
    memberCount: 0,
    stampValue: 50,
    cycleNo: 1,
    meetingDay: 'Weekly',
  },
  loanShapes: DEFAULT_LOAN_SHAPES,
  deposits: [],
  loans: [],
  repayments: [],
  ledger: [],
  members: [],
  summary: null,
};

function cacheKeyFor(userId, groupId) {
  if (!userId) return null;
  return groupId ? `${CACHE_KEY_PREFIX}${userId}_${groupId}` : `${CACHE_KEY_PREFIX}${userId}`;
}

function loadCachedData(userId, groupId) {
  const key = cacheKeyFor(userId, groupId);
  if (!key) return null;
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    const hasLegacySeed =
      (parsed.members || []).some(
        (m) => typeof m.id === 'string' && m.id.startsWith('m') && !m.id.includes('-')
      ) || parsed.groupProfile?.name === 'Lakshi Group';
    if (hasLegacySeed) {
      localStorage.removeItem(key);
      return null;
    }
    return {
      groupProfile: parsed.groupProfile || EMPTY_GROUP_DATA.groupProfile,
      loanShapes: parsed.loanShapes?.length > 0 ? parsed.loanShapes : DEFAULT_LOAN_SHAPES,
      deposits: Array.isArray(parsed.deposits) ? parsed.deposits : [],
      loans: (parsed.loans || []).map((l) => ({
        ...l,
        status: l.status?.toLowerCase() === 'paid' ? 'Paid' : 'Active',
      })),
      repayments: Array.isArray(parsed.repayments) ? parsed.repayments : [],
      ledger: (parsed.ledger || []).map((item) => ({
        ...item,
        type: item.type
          ? item.type.charAt(0).toUpperCase() + item.type.slice(1).toLowerCase()
          : 'Deposit',
      })),
      members: Array.isArray(parsed.members) ? parsed.members : [],
      summary: parsed.summary || null,
    };
  } catch (e) {
    console.error('Error loading SHG data from localStorage:', e);
    return null;
  }
}

export function DataProvider({ children }) {
  const { isAuthenticated, user, selectedGroupId, needsGroupSelection } = useAuth();
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState('idle'); // 'idle' | 'loading' | 'ready' | 'error'
  const [syncError, setSyncError] = useState(null);

  const [data, setData] = useState(
    () => loadCachedData(user?.id, selectedGroupId) || EMPTY_GROUP_DATA
  );
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  // Persist to per-user + per-SHG localStorage key
  useEffect(() => {
    const key = cacheKeyFor(user?.id, selectedGroupId || data.groupProfile?.id);
    if (!key || !data.groupProfile?.id) return;
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.error('Error saving SHG data to localStorage:', e);
    }
  }, [data, user?.id, selectedGroupId]);

  // Synchronize authoritative state from API (stable reference via dataRef, preserves valid data on error)
  const syncSnapshot = useCallback(async (targetUserId, targetGroupId) => {
    const activeUserId = targetUserId ?? user?.id;
    const activeGroupId = targetGroupId ?? selectedGroupId;
    if (!api.getToken()) return { success: false, error: 'Not authenticated' };
    if (user?.role === 'do' && !activeGroupId) {
      return { success: false, error: 'Select an SHG to continue' };
    }

    setIsSyncing(true);
    setSyncStatus('loading');
    setSyncError(null);

    try {
      const snapshot = await api.getSnapshot();
      if (!snapshot) throw new Error('Empty snapshot from server');

      const normalizedMembers = snapshot.members || [];

      const normalizedShapes = (snapshot.loanShapes || []).map((s) => ({
        id: s.code || s.id,
        code: s.code || s.id,
        name: s.name,
        symbol: s.symbol || s.code || s.id,
        value: Number(s.value),
        color: s.color || '#0d9488',
        repaymentValue: s.repaymentValue,
      }));

      const normalizedLoans = (snapshot.loans || []).map((l) => ({
        ...l,
        status: l.status?.toLowerCase() === 'paid' ? 'Paid' : 'Active',
        principalAmount: Number(l.principalAmount),
      }));

      const normalizedDeposits = (snapshot.deposits || []).map((d) => ({
        ...d,
        amount: Number(d.amount ?? d.totalAmount ?? 0),
        totalStamps: Number(d.totalStamps ?? 0),
      }));

      const normalizedRepayments = (snapshot.repayments || []).map((r) => ({
        ...r,
        amountPaid: Number(r.amountPaid ?? 0),
        interestDeducted: Number(r.interestDeducted ?? 0),
        principalDeducted: Number(r.principalDeducted ?? 0),
      }));

      const normalizedLedger = (snapshot.ledger || []).map((item) => ({
        ...item,
        amount: Number(item.amount ?? 0),
        type: item.type
          ? item.type.charAt(0).toUpperCase() + item.type.slice(1).toLowerCase()
          : 'Deposit',
      }));

      const prev = dataRef.current;
      const freshData = {
        groupProfile: snapshot.groupProfile || prev.groupProfile,
        loanShapes: normalizedShapes.length > 0 ? normalizedShapes : prev.loanShapes,
        members: normalizedMembers,
        deposits: normalizedDeposits,
        loans: normalizedLoans,
        repayments: normalizedRepayments,
        ledger: normalizedLedger,
        summary: snapshot.summary || null,
      };

      setData(freshData);
      const key = cacheKeyFor(activeUserId, activeGroupId || freshData.groupProfile?.id);
      if (key && freshData.groupProfile?.id) {
        try {
          localStorage.setItem(key, JSON.stringify(freshData));
        } catch {
          // ignore
        }
      }
      setSyncStatus('ready');
      return { success: true };
    } catch (err) {
      const msg = err?.message || 'Failed to sync from server';
      console.warn('[PWA Data] Sync failed, preserving existing data:', err);
      setSyncError(msg);
      setSyncStatus('error');
      return { success: false, error: msg };
    } finally {
      setIsSyncing(false);
    }
  }, [user?.id, user?.role, selectedGroupId]);

  // Hydrate cache immediately on login / user switch / SHG switch, then refresh live from DB
  useEffect(() => {
    if (!isAuthenticated || !user?.id || !api.getToken() || needsGroupSelection) {
      setData(EMPTY_GROUP_DATA);
      setSyncStatus('idle');
      setSyncError(null);
      return;
    }

    const cached = loadCachedData(user.id, selectedGroupId);
    if (cached && cached.groupProfile?.id) {
      setData(cached);
      setSyncStatus('ready');
    } else {
      setData(EMPTY_GROUP_DATA);
      setSyncStatus('loading');
    }

    syncSnapshot(user.id, selectedGroupId);
  }, [isAuthenticated, user?.id, selectedGroupId, needsGroupSelection, syncSnapshot]);

  // -------------------------------------------------------------
  // CRUD Actions (End-to-End API Connected with Offline Fallback)
  // -------------------------------------------------------------

  const assertCycleOpen = (targetDate) => {
    const lockState = getCycleEndState(dataRef.current.groupProfile, dataRef.current.deposits);
    if (lockState.entryDisabled || (lockState.endWeekEnd && targetDate > lockState.endWeekEnd)) {
      return '50-week cycle limit reached. PWA entries are disabled after week 50.';
    }
    return null;
  };

  const addDeposit = async ({ date, note, memberDeposits, totalStamps, totalAmount, amount }) => {
    const depositDate = date || getLocalTodayYMD();
    const lockError = assertCycleOpen(depositDate);
    if (lockError) {
      return { success: false, error: lockError };
    }
    const finalAmount = Number(totalAmount ?? amount ?? 0);
    const finalStamps = Number(totalStamps ?? 0);
    const depositNote = note || 'Meeting Member Savings';
    const contributingMembers = (memberDeposits || []).filter((m) => Number(m.stamps) > 0);

    const canUseApi =
      api.getToken() &&
      contributingMembers.length > 0 &&
      contributingMembers.every((m) => isUUID(m.memberId));

    if (canUseApi) {
      try {
        const res = await api.createDeposit({
          date: depositDate,
          note: depositNote,
          items: contributingMembers.map((m) => ({
            memberId: m.memberId,
            stamps: Number(m.stamps),
          })),
        });
        if (res) {
          await syncSnapshot();
          return { success: true, isOffline: false, data: res };
        }
      } catch (err) {
        if (!isNetworkFailure(err)) {
          return { success: false, error: err?.message || 'Failed to record deposit' };
        }
        console.warn('[PWA Data] Remote deposit failed, executing offline fallback:', err);
      }
    }

    const depositId = 'dep-' + Date.now();
    const newDeposit = {
      id: depositId,
      amount: finalAmount,
      totalStamps: finalStamps,
      date: depositDate,
      approvalStatus: 'approved',
      note: depositNote,
      memberDeposits: memberDeposits || [],
    };

    const newLedgerEntries =
      contributingMembers.length > 0
        ? contributingMembers.map((m, idx) => ({
            id: `led-${Date.now()}-${idx}-${m.memberId}`,
            type: 'Deposit',
            amount: Number(m.amount),
            date: depositDate,
            memberId: m.memberId,
            memberName: m.memberName,
            stamps: m.stamps,
            depositId,
            description: `Deposit - ${m.memberName} (${m.stamps} ${m.stamps === 1 ? 'stamp' : 'stamps'})`,
          }))
        : [
            {
              id: 'led-' + Date.now(),
              type: 'Deposit',
              amount: finalAmount,
              date: depositDate,
              depositId,
              description: depositNote,
            },
          ];

    const deltaByMember = new Map(
      contributingMembers.map((m) => [m.memberId, { stamps: Number(m.stamps), amount: Number(m.amount) }])
    );

    setData((prev) => {
      const prevCycle = prev.groupProfile?.cycle;
      const nextCycle = prevCycle
        ? {
            ...prevCycle,
            totalDeposit: Number(prevCycle.totalDeposit ?? 0) + finalAmount,
            totalStamps: Number(prevCycle.totalStamps ?? 0) + finalStamps,
            currentBalance: Number(prevCycle.currentBalance ?? 0) + finalAmount,
          }
        : undefined;
      return {
        ...prev,
        groupProfile: nextCycle ? { ...prev.groupProfile, cycle: nextCycle } : prev.groupProfile,
        members: prev.members.map((m) => {
          const d = deltaByMember.get(m.id);
          if (!d || !m.cycleStats) return m;
          return {
            ...m,
            cycleStats: {
              ...m.cycleStats,
              totalDeposit: Number(m.cycleStats.totalDeposit ?? 0) + d.amount,
              totalStamps: Number(m.cycleStats.totalStamps ?? 0) + d.stamps,
              currentBalance: Number(m.cycleStats.currentBalance ?? 0) + d.amount,
            },
          };
        }),
        deposits: [newDeposit, ...prev.deposits],
        ledger: [...newLedgerEntries, ...prev.ledger],
      };
    });

    return { success: true, isOffline: Boolean(api.getToken()), data: newDeposit };
  };

  const createLoan = async ({ memberId, memberName, principalAmount, date, stamps }) => {
    const loanDate = date || getLocalTodayYMD();
    const lockError = assertCycleOpen(loanDate);
    if (lockError) {
      return { success: false, error: lockError };
    }
    const loanPrincipal = Number(principalAmount);
    const member = dataRef.current.members.find((m) => m.id === memberId);
    const resolvedMemberName = memberName || member?.name || 'Member';

    const canUseApi = api.getToken() && isUUID(memberId) && (stamps || []).length > 0;

    if (canUseApi) {
      try {
        const res = await api.createLoan({
          memberId,
          date: loanDate,
          stamps: stamps.map((st) => ({
            shape: st.shape || st.shapeId || st.code,
          })),
        });
        if (res) {
          await syncSnapshot();
          return { success: true, isOffline: false, data: res };
        }
      } catch (err) {
        if (!isNetworkFailure(err)) {
          return { success: false, error: err?.message || 'Failed to disburse loan' };
        }
        console.warn('[PWA Data] Remote loan disbursal failed, executing offline fallback:', err);
      }
    }

    const loanId = 'loan-' + Date.now();
    const ledgerId = 'led-' + Date.now();
    const stampsSummary = (stamps || [])
      .map((s) => {
        const raw = s.shape || s.shapeId;
        return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Stamp';
      })
      .join(', ');

    const newLoan = {
      id: loanId,
      memberId,
      memberName: resolvedMemberName,
      principalAmount: loanPrincipal,
      date: loanDate,
      monthlyInterestRate: Number(dataRef.current.groupProfile?.monthlyInterestRate ?? 0.02),
      status: 'Active',
      approvalStatus: 'approved',
      stamps: stamps || [],
    };

    const newLedgerEntry = {
      id: ledgerId,
      type: 'Loan',
      amount: loanPrincipal,
      date: loanDate,
      memberId,
      memberName: resolvedMemberName,
      loanId,
      description: `Loan Disbursed - ${resolvedMemberName}${stampsSummary ? ` (${stampsSummary})` : ''}`,
    };

    setData((prev) => {
      const prevCycle = prev.groupProfile?.cycle;
      const nextCycle = prevCycle
        ? {
            ...prevCycle,
            totalNumberOfLoans: Number(prevCycle.totalNumberOfLoans ?? 0) + 1,
            totalLoan: Number(prevCycle.totalLoan ?? 0) + loanPrincipal,
            totalOutstanding: Number(prevCycle.totalOutstanding ?? 0) + loanPrincipal,
            currentBalance: Number(prevCycle.currentBalance ?? 0) - loanPrincipal,
          }
        : undefined;
      return {
        ...prev,
        groupProfile: nextCycle ? { ...prev.groupProfile, cycle: nextCycle } : prev.groupProfile,
        members: prev.members.map((m) =>
          m.id === memberId && m.cycleStats
            ? {
                ...m,
                cycleStats: {
                  ...m.cycleStats,
                  totalNumberOfLoans: Number(m.cycleStats.totalNumberOfLoans ?? 0) + 1,
                  totalLoan: Number(m.cycleStats.totalLoan ?? 0) + loanPrincipal,
                  totalOutstanding: Number(m.cycleStats.totalOutstanding ?? 0) + loanPrincipal,
                },
              }
            : m
        ),
        loans: [newLoan, ...prev.loans],
        ledger: [newLedgerEntry, ...prev.ledger],
      };
    });

    return { success: true, isOffline: Boolean(api.getToken()), data: newLoan };
  };

  const addRepayment = async ({
    loanId,
    memberId,
    memberName,
    amountPaid,
    date,
    stamps,
    principalAmounts,
  }) => {
    const repaymentDate = date || getLocalTodayYMD();
    const lockError = assertCycleOpen(repaymentDate);
    if (lockError) {
      return { success: false, error: lockError };
    }
    const current = dataRef.current;
    const targetLoan = loanId ? current.loans.find((l) => l.id === loanId) : null;
    const resolvedMemberId = memberId || targetLoan?.memberId;
    if (!resolvedMemberId && !targetLoan) {
      return { success: false, error: 'Member not found for repayment' };
    }

    const resolvedMember = current.members.find((m) => m.id === resolvedMemberId);
    const resolvedMemberName =
      memberName || targetLoan?.memberName || resolvedMember?.name || 'Member';

    const hasEntries = (stamps || []).length > 0 || (principalAmounts || []).length > 0;
    const canUseApi =
      api.getToken() && (isUUID(resolvedMemberId) || isUUID(loanId)) && hasEntries;

    if (canUseApi) {
      try {
        const res = await api.createRepayment({
          ...(isUUID(loanId) ? { loanId } : {}),
          memberId: isUUID(resolvedMemberId) ? resolvedMemberId : undefined,
          date: repaymentDate,
          stamps: (stamps || []).map((st) => ({
            shape: st.shape || st.shapeId || st.code,
          })),
          ...(Array.isArray(principalAmounts) ? { principalAmounts } : {}),
        });
        if (res) {
          await syncSnapshot();
          return { success: true, isOffline: false, data: res };
        }
      } catch (err) {
        if (!isNetworkFailure(err)) {
          return { success: false, error: err?.message || 'Failed to record repayment' };
        }
        console.warn('[PWA Data] Remote repayment failed, executing offline fallback:', err);
      }
    }

    const mc = resolvedMember?.cycleStats;
    const explicitIntSum = (stamps || []).reduce((sum, st) => sum + Number(st.value || 0), 0);
    const explicitPrinSum = Array.isArray(principalAmounts)
      ? principalAmounts.reduce((sum, v) => sum + Number(v || 0), 0)
      : null;

    const waterfall = mc
      ? (() => {
          const totalOut = Math.max(0, Number(mc.totalOutstanding ?? 0));
          const intOut = Math.max(0, Number(mc.interestOutstanding ?? 0));
          const prinOut = Math.max(0, totalOut - intOut);
          const interestDeducted =
            explicitPrinSum !== null
              ? Math.min(explicitIntSum, intOut)
              : Math.min(amountPaid, intOut);
          const principalDeducted =
            explicitPrinSum !== null
              ? Math.min(explicitPrinSum, prinOut)
              : Math.min(prinOut, Math.max(0, amountPaid - interestDeducted));
          const finalPaid = interestDeducted + principalDeducted;
          const newTotalOut = Math.max(0, totalOut - finalPaid);
          return {
            amountPaid: finalPaid,
            interestDeducted,
            principalDeducted,
            newRemainingPrincipal: Math.max(0, prinOut - principalDeducted),
            willBeFullyPaid: newTotalOut <= 0,
          };
        })()
      : explicitPrinSum !== null
        ? {
            amountPaid: explicitIntSum + explicitPrinSum,
            interestDeducted: explicitIntSum,
            principalDeducted: explicitPrinSum,
            newRemainingPrincipal: 0,
            willBeFullyPaid: false,
          }
        : targetLoan
          ? processRepaymentWaterfall(targetLoan, current.repayments, amountPaid, repaymentDate)
          : {
              amountPaid,
              interestDeducted: 0,
              principalDeducted: amountPaid,
              newRemainingPrincipal: 0,
              willBeFullyPaid: false,
            };

    const repaymentId = 'rep-' + Date.now();
    const ledgerId = 'led-' + Date.now();

    const newRepayment = {
      id: repaymentId,
      loanId: targetLoan?.id || null,
      memberId: resolvedMemberId,
      memberName: resolvedMemberName,
      amountPaid: waterfall.amountPaid,
      interestDeducted: waterfall.interestDeducted,
      principalDeducted: waterfall.principalDeducted,
      date: repaymentDate,
      approvalStatus: 'approved',
      stamps: stamps || [],
    };

    const newLedgerEntry = {
      id: ledgerId,
      type: 'Repayment',
      amount: waterfall.amountPaid,
      date: repaymentDate,
      memberId: resolvedMemberId,
      memberName: resolvedMemberName,
      loanId: targetLoan?.id || null,
      description: `Loan Repayment - ${resolvedMemberName} (Int: ₹${waterfall.interestDeducted}, Prin: ₹${waterfall.principalDeducted})`,
    };

    setData((prev) => {
      const prevCycle = prev.groupProfile?.cycle;
      const nextCycle = prevCycle
        ? {
            ...prevCycle,
            totalRepaymentsPrincipal:
              Number(prevCycle.totalRepaymentsPrincipal ?? 0) + waterfall.principalDeducted,
            totalRepaymentsInterest:
              Number(prevCycle.totalRepaymentsInterest ?? 0) + waterfall.interestDeducted,
            totalOutstanding: Math.max(
              0,
              Number(prevCycle.totalOutstanding ?? 0) - waterfall.principalDeducted
            ),
            currentBalance: Number(prevCycle.currentBalance ?? 0) + waterfall.amountPaid,
          }
        : undefined;

      return {
        ...prev,
        groupProfile: nextCycle ? { ...prev.groupProfile, cycle: nextCycle } : prev.groupProfile,
        members: prev.members.map((m) =>
          m.id === resolvedMemberId && m.cycleStats
            ? {
                ...m,
                cycleStats: {
                  ...m.cycleStats,
                  totalRepaymentsPrincipal:
                    Number(m.cycleStats.totalRepaymentsPrincipal ?? 0) + waterfall.principalDeducted,
                  totalRepaymentsInterest:
                    Number(m.cycleStats.totalRepaymentsInterest ?? 0) + waterfall.interestDeducted,
                  totalRepaid: Number(m.cycleStats.totalRepaid ?? 0) + waterfall.amountPaid,
                  interestOutstanding: Math.max(
                    0,
                    Number(m.cycleStats.interestOutstanding ?? 0) - waterfall.interestDeducted
                  ),
                  totalOutstanding: Math.max(
                    0,
                    Number(m.cycleStats.totalOutstanding ?? 0) - waterfall.amountPaid
                  ),
                },
              }
            : m
        ),
        loans: prev.loans.map((loan) =>
          (targetLoan && loan.id === targetLoan.id) ||
          (waterfall.willBeFullyPaid && loan.memberId === resolvedMemberId)
            ? { ...loan, status: waterfall.willBeFullyPaid ? 'Paid' : loan.status }
            : loan
        ),
        repayments: [newRepayment, ...prev.repayments],
        ledger: [newLedgerEntry, ...prev.ledger],
      };
    });

    return { success: true, isOffline: Boolean(api.getToken()), data: newRepayment };
  };

  const resetData = async () => {
    if (api.getToken()) {
      return syncSnapshot();
    }
    const key = cacheKeyFor(user?.id, selectedGroupId);
    if (key) localStorage.removeItem(key);
    setData(EMPTY_GROUP_DATA);
    return { success: true };
  };

  const hasLoadedData = Boolean(data.groupProfile?.id);

  return (
    <DataContext.Provider
      value={{
        groupProfile: data.groupProfile,
        loanShapes: data.loanShapes?.length > 0 ? data.loanShapes : DEFAULT_LOAN_SHAPES,
        deposits: data.deposits,
        loans: data.loans,
        repayments: data.repayments,
        ledger: data.ledger,
        members: data.members,
        summary: data.summary,
        isSyncing,
        syncStatus,
        syncError,
        hasLoadedData,
        syncSnapshot,
        addDeposit,
        createLoan,
        addRepayment,
        resetData,
      }}
    >
      {children}
    </DataContext.Provider>
  );
}

export function useData() {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
}
