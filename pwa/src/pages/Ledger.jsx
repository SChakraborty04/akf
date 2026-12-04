import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  Calendar,
  Check,
  ChevronRight,
  Clock,
  Search,
  Users,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useData } from '../context/DataContext';
import { formatCurrency, formatDate } from '../utils/formatters';
import { formatWeekDateRange } from '../utils/dates';
import { buildShgWeeklyLedger } from '../utils/weeklyLedger';
import MemberDetailModal from '../components/MemberDetailModal';

function formatWeekTitle(week, t) {
  const num = week.weekNo && week.weekNo !== 'Pre' ? week.weekNo : String(Math.max(1, Number(week.weekNumber ?? 1))).padStart(3, '0');
  return `${t('weekLabel')} ${num}`;
}

export default function Ledger() {
  const { language, t } = useLanguage();
  const {
    groupProfile = {},
    members = [],
    deposits = [],
    loans = [],
    repayments = [],
    isSyncing,
    syncStatus,
    syncError,
    hasLoadedData,
    syncSnapshot,
  } = useData();

  const [selectedWeekKey, setSelectedWeekKey] = useState(null);
  const [sortOrder, setSortOrder] = useState('newest'); // 'newest' | 'oldest'
  const [searchQuery, setSearchQuery] = useState('');
  const [modalMember, setModalMember] = useState(null);

  const ledger = useMemo(
    () =>
      buildShgWeeklyLedger({
        groupProfile,
        members,
        deposits,
        loans,
        repayments,
      }),
    [groupProfile, members, deposits, loans, repayments],
  );

  const displayedWeeks = sortOrder === 'newest' ? ledger.weeks : ledger.weeksChronological;

  const selectedWeek = useMemo(() => {
    if (!selectedWeekKey) return null;
    return ledger.weeksChronological.find((w) => w.weekKey === selectedWeekKey) || null;
  }, [selectedWeekKey, ledger.weeksChronological]);

  const filteredWeekMembers = useMemo(() => {
    if (!selectedWeek) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return selectedWeek.members;
    return selectedWeek.members.filter(
      (m) =>
        String(m.memberName || '').toLowerCase().includes(q) ||
        String(m.hhNo || '').toLowerCase().includes(q),
    );
  }, [selectedWeek, searchQuery]);

  const openMemberModal = (memberId) => {
    const full = members.find((m) => m.id === memberId);
    if (full) setModalMember(full);
  };

  return (
    <div className="space-y-4 animate-fadeIn pb-28">
      {/* Header Banner */}
      <div className="bg-indigo-800 text-white p-4 rounded-2xl shadow-sm flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-extrabold text-base truncate">{t('navLedger')}</h1>
            {groupProfile?.cycleNo ? (
              <span className="px-2 py-0.5 rounded-full bg-indigo-700 text-indigo-100 text-[10px] font-bold shrink-0">
                {t('cyclePrefix')} #{groupProfile.cycleNo}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-indigo-200 mt-0.5 truncate">{t('weeklyLedgerSubtitle')}</p>
        </div>
        <div className="bg-indigo-700 p-2.5 rounded-xl text-indigo-200 shrink-0">
          <BookOpen className="w-6 h-6" />
        </div>
      </div>

      {/* Sync Error Banner if offline / retry needed */}
      {syncError && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3 flex items-center justify-between gap-2 text-rose-900">
          <span className="text-xs font-semibold truncate">
            {t('syncIssuePrefix')}: {syncError}
          </span>
          <button
            type="button"
            onClick={() => syncSnapshot()}
            disabled={isSyncing}
            className="px-3 py-1 rounded-xl bg-rose-600 text-white text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
          >
            {isSyncing ? t('syncingLabel') : t('retry')}
          </button>
        </div>
      )}

      {/* Cycle Summary KPI Strip */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-3.5 space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-2.5">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
              {t('totalLoanOutstandingLabel')}
            </span>
            <span className="text-base font-black text-purple-700 font-mono block mt-0.5">
              {formatCurrency(ledger.currentOutstandingAmount)}
            </span>
          </div>
          <div className="bg-emerald-50 border border-emerald-200/80 rounded-xl p-2.5">
            <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider block">
              {t('boxBalanceLabel')}
            </span>
            <span className="text-base font-black text-emerald-800 font-mono block mt-0.5">
              {formatCurrency(ledger.currentBoxAmount)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-100 text-center">
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              {t('depositsCol')}
            </span>
            <span className="text-xs font-black text-blue-700 font-mono">
              {formatCurrency(ledger.totalSaving)}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              {t('loansCol')}
            </span>
            <span className="text-xs font-black text-rose-700 font-mono">
              {formatCurrency(ledger.totalLoanDisbursed)}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              {t('repaymentsCol')}
            </span>
            <span className="text-xs font-black text-emerald-700 font-mono">
              {formatCurrency(ledger.totalRepaid)}
            </span>
          </div>
        </div>
      </div>

      {/* Loading skeleton on initial fetch */}
      {syncStatus === 'loading' && !hasLoadedData ? (
        <div className="space-y-2.5 animate-pulse">
          {[0, 1, 2].map((i) => (
            <div key={i} className="bg-white h-28 rounded-2xl border border-slate-200" />
          ))}
        </div>
      ) : selectedWeek ? (
        /* ===================================================================== */
        /* SELECTED WEEK: MEMBER-WISE DISTRIBUTION                                */
        /* ===================================================================== */
        <div className="space-y-3.5 animate-fadeIn">
          {/* Back + Selected Week Card */}
          <button
            type="button"
            onClick={() => {
              setSelectedWeekKey(null);
              setSearchQuery('');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:text-indigo-700 hover:border-indigo-300 text-xs font-bold shadow-2xs transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t('backToWeeks')}</span>
          </button>

          {/* Week Header Summary */}
          <div className="bg-white rounded-2xl border border-indigo-200 shadow-xs p-3.5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center flex-wrap gap-1.5">
                  <span className="px-2.5 py-0.5 rounded-lg bg-indigo-700 text-white text-xs font-black font-mono">
                    {formatWeekTitle(selectedWeek, t)}
                  </span>
                  {selectedWeek.isCurrentWeek && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-extrabold uppercase">
                      {t('currentWeekLabel')}
                    </span>
                  )}
                </div>
                <div className="text-xs font-bold text-slate-800 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span>{formatDate(selectedWeek.date, language)}</span>
                </div>
                <span className="text-[11px] text-slate-400 font-medium block">
                  {formatWeekDateRange(selectedWeek.weekStartYMD, selectedWeek.weekEndYMD, language)}
                </span>
              </div>

              <div className="text-right shrink-0">
                <span className="text-[10px] font-bold text-slate-400 uppercase block">
                  {t('boxBalanceLabel')}
                </span>
                <span className="text-sm font-black text-emerald-700 font-mono">
                  {formatCurrency(selectedWeek.boxAmount)}
                </span>
                <span className="text-[10px] font-bold text-slate-500 block mt-0.5">
                  {t('outstandingLabel')}: {formatCurrency(selectedWeek.outstandingAmount)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-100 text-center text-xs">
              <div className="bg-blue-50/70 border border-blue-100 rounded-xl py-1.5 px-1">
                <span className="text-[10px] font-bold text-blue-600 block">
                  {t('depositsCol')}
                </span>
                <span className="font-mono font-black text-blue-700 block">
                  {formatCurrency(selectedWeek.totalDeposit)}
                </span>
                <span className="text-[10px] text-blue-500 font-semibold">
                  {selectedWeek.noOfStamps} {t('stampsShort')}
                </span>
              </div>
              <div className="bg-rose-50/70 border border-rose-100 rounded-xl py-1.5 px-1">
                <span className="text-[10px] font-bold text-rose-600 block">{t('loansCol')}</span>
                <span className="font-mono font-black text-rose-700 block">
                  {formatCurrency(selectedWeek.loanDisbursed)}
                </span>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-100 rounded-xl py-1.5 px-1">
                <span className="text-[10px] font-bold text-emerald-600 block">
                  {t('repaymentsCol')}
                </span>
                <span className="font-mono font-black text-emerald-700 block">
                  {formatCurrency(selectedWeek.repayment)}
                </span>
              </div>
            </div>
          </div>

          {/* Search & Count */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-indigo-700" />
                <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                  {t('memberDistributionTitle')} ({filteredWeekMembers.length}/
                  {selectedWeek.members.length})
                </span>
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('searchMemberPlaceholder')}
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {/* Member-wise Cards for Selected Week */}
          <div className="space-y-2.5">
            {filteredWeekMembers.length === 0 ? (
              <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400 text-xs">
                {t('noMemberTransactions')}
              </div>
            ) : (
              filteredWeekMembers.map((m) => {
                const isPending = m.approvalStatus === 'pending';
                const hasActivity =
                  m.totalDeposit > 0 || m.loanDisbursed > 0 || m.repayment > 0;

                return (
                  <button
                    key={m.memberId}
                    type="button"
                    onClick={() => openMemberModal(m.memberId)}
                    className={`w-full text-left bg-white rounded-2xl border p-3.5 space-y-2.5 shadow-2xs transition cursor-pointer ${
                      isPending
                        ? 'border-amber-300 bg-amber-50/20 hover:border-amber-400'
                        : hasActivity
                          ? 'border-slate-200 hover:border-indigo-300'
                          : 'border-slate-200/70 opacity-85 hover:border-slate-300'
                    }`}
                  >
                    {/* Member Header */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-xs text-slate-900 truncate">
                            {m.memberName}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                        </div>
                        <span className="text-[10px] font-mono font-semibold text-slate-400 block">
                          {m.hhNo}
                        </span>
                      </div>

                      {isPending ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 shrink-0">
                          <Clock className="w-3 h-3" />
                          <span>{t('approvalPendingBadge')}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
                          <Check className="w-3 h-3" />
                          <span>{t('approvalApprovedBadge')}</span>
                        </span>
                      )}
                    </div>

                    {/* Weekly Deposit / Loan / Repayment Figures */}
                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-xs">
                      <div>
                        <span className="text-[10px] text-slate-400 font-semibold block">
                          {t('depositsCol')} ({m.noOfStamps} {t('stampsShort')})
                        </span>
                        <span
                          className={`font-mono font-bold ${
                            m.totalDeposit > 0 ? 'text-blue-700' : 'text-slate-400'
                          }`}
                        >
                          {formatCurrency(m.totalDeposit)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 font-semibold block">
                          {t('loansCol')}
                        </span>
                        <span
                          className={`font-mono font-bold ${
                            m.loanDisbursed > 0 ? 'text-rose-700' : 'text-slate-400'
                          }`}
                        >
                          {formatCurrency(m.loanDisbursed)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 font-semibold block">
                          {t('repaymentsCol')}
                        </span>
                        <span
                          className={`font-mono font-bold ${
                            m.repayment > 0 ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          {formatCurrency(m.repayment)}
                        </span>
                      </div>
                    </div>

                    {/* Running Cumulative Member Balances */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] bg-slate-50/70 -mx-3.5 -mb-3.5 px-3.5 py-2 rounded-b-2xl">
                      <div>
                        <span className="text-slate-400 font-semibold">{t('outstandingLabel')}: </span>
                        <span className="font-mono font-bold text-slate-700">
                          {formatCurrency(m.outstandingAmount)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 font-semibold">{t('balanceLabel')}: </span>
                        <span className="font-mono font-black text-slate-900">
                          {formatCurrency(m.balanceAmount)}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* ===================================================================== */
        /* WEEK-WISE SHG REGISTER LIST                                           */
        /* ===================================================================== */
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1 gap-2">
            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
              {t('weeklyHistoryTitle')} ({displayedWeeks.length})
            </span>

            {displayedWeeks.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-600 hover:text-indigo-700 hover:border-indigo-200 cursor-pointer transition"
              >
                <ArrowUpDown className="w-3 h-3" />
                <span>
                  {sortOrder === 'newest' ? t('sortNewest') : t('sortChronological')}
                </span>
              </button>
            )}
          </div>

          {displayedWeeks.length === 0 ? (
            /* Imported SHG baseline view when zero weekly meetings recorded yet */
            <div className="space-y-3">
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-amber-900 font-medium">
                {ledger.memberBaselines.length > 0
                  ? t('cycleBaselineFallbackNote')
                  : t('noLedger')}
              </div>

              {ledger.memberBaselines.map((mb) => (
                <button
                  key={mb.memberId}
                  type="button"
                  onClick={() => openMemberModal(mb.memberId)}
                  className="w-full text-left bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2 hover:border-indigo-300 transition cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-bold text-xs text-slate-900">{mb.memberName}</div>
                      <span className="text-[10px] font-mono text-slate-400">{mb.hhNo}</span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-300" />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-400 block">
                        {t('depositsCol')} ({mb.totalStamps} {t('stampsShort')})
                      </span>
                      <span className="font-mono font-bold text-blue-700">
                        {formatCurrency(mb.totalDeposit)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">{t('outstandingLabel')}</span>
                      <span className="font-mono font-bold text-purple-700">
                        {formatCurrency(mb.totalOutstanding)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-slate-400 block">{t('repaymentsCol')}</span>
                      <span className="font-mono font-bold text-emerald-700">
                        {formatCurrency(mb.repaidTotal)}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            displayedWeeks.map((w) => (
              <button
                key={w.weekKey}
                type="button"
                onClick={() => setSelectedWeekKey(w.weekKey)}
                className="w-full text-left bg-white rounded-2xl border border-slate-200 shadow-2xs hover:border-indigo-300 transition-all overflow-hidden cursor-pointer group"
              >
                <div className="p-3.5 space-y-3">
                  {/* Top Row: Week badge, Date, Pending / Current indicator */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span className="px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 font-mono font-black text-xs">
                          {formatWeekTitle(w, t)}
                        </span>
                        {w.isCurrentWeek && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-extrabold uppercase">
                            {t('currentWeekLabel')}
                          </span>
                        )}
                        {w.pendingMembersCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                            <Clock className="w-2.5 h-2.5" />
                            <span>{w.pendingMembersCount}</span>
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-slate-800">
                        {formatDate(w.date, language)}
                      </div>
                      <span className="text-[11px] text-slate-400 block">
                        {formatWeekDateRange(w.weekStartYMD, w.weekEndYMD, language)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 text-indigo-600 text-xs font-bold shrink-0">
                      <span>
                        {w.activeMembersCount}/{w.totalMembersCount}
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>

                  {/* Deposit / Loan / Repayment Columns */}
                  <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-100 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-400 font-semibold block">
                        {t('depositsCol')} ({w.noOfStamps} {t('stampsShort')})
                      </span>
                      <span className="font-mono font-black text-blue-700">
                        {formatCurrency(w.totalDeposit)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 font-semibold block">
                        {t('loansCol')}
                      </span>
                      <span className="font-mono font-bold text-rose-700">
                        {formatCurrency(w.loanDisbursed)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-slate-400 font-semibold block">
                        {t('repaymentsCol')}
                      </span>
                      <span className="font-mono font-bold text-emerald-700">
                        {formatCurrency(w.repayment)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Bottom Footer Bar: Outstanding & Box Cash + Member Distribution CTA */}
                <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <div className="flex items-center gap-3">
                    <span>
                      <span className="text-slate-400 font-semibold">{t('outstandingLabel')}: </span>
                      <span className="font-mono font-bold text-slate-700">
                        {formatCurrency(w.outstandingAmount)}
                      </span>
                    </span>
                    <span>
                      <span className="text-slate-400 font-semibold">{t('boxBalanceLabel')}: </span>
                      <span className="font-mono font-black text-emerald-700">
                        {formatCurrency(w.boxAmount)}
                      </span>
                    </span>
                  </div>
                  <span className="font-bold text-indigo-700 text-[10px] uppercase tracking-wide shrink-0">
                    {t('viewMembers')}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      )}

      {/* Member Detail Modal when tapping any member row */}
      {modalMember && (
        <MemberDetailModal member={modalMember} onClose={() => setModalMember(null)} />
      )}
    </div>
  );
}

