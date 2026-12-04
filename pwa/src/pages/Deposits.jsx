import React, { useState, useMemo } from 'react';
import { PiggyBank, Plus, Calendar, ChevronDown, ChevronUp, Users, Coins, User, Lock } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useData } from '../context/DataContext';
import { filterByDateRange } from '../utils/calculations';
import { formatCurrency, formatDate } from '../utils/formatters';
import { groupItemsByWeek, getCycleEndState } from '../utils/dates';
import DateRangeFilter from '../components/DateRangeFilter';
import QuickActionModal from '../components/QuickActionModal';
import LoadingButton from '../components/LoadingButton';
import WeeklyVisualization from '../components/WeeklyVisualization';
import WeekSectionHeader from '../components/WeekSectionHeader';
import { useToast } from '../context/ToastContext';

export default function Deposits() {
  const { language, t } = useLanguage();
  const { deposits, loans = [], repayments = [], groupProfile = {}, members = [] } = useData();
  const toast = useToast();
  const cycleEndState = useMemo(
    () => getCycleEndState(groupProfile, deposits),
    [groupProfile, deposits]
  );

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [selectedMemberFilter, setSelectedMemberFilter] = useState('');
  const [selectedWeekKey, setSelectedWeekKey] = useState(null);
  const [expandedDepositId, setExpandedDepositId] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);

  // 1. Date filter
  const dateFiltered = filterByDateRange(deposits, startDate, endDate, 'date');

  // 2. Member filter
  const filteredDeposits = selectedMemberFilter
    ? dateFiltered.filter((dep) => {
        if (!dep.memberDeposits) return true;
        const memDep = dep.memberDeposits.find((m) => m.memberId === selectedMemberFilter);
        return memDep && Number(memDep.stamps) > 0;
      })
    : dateFiltered;

  const getDepositAmount = (d) => {
    if (selectedMemberFilter && d.memberDeposits) {
      const memDep = d.memberDeposits.find((m) => m.memberId === selectedMemberFilter);
      return Number(memDep?.amount || 0);
    }
    return Number(d.amount || 0);
  };

  // 3. Weekly grouping for chart & list
  const fallbackDates = useMemo(
    () => [
      ...deposits.map((d) => d.date),
      ...loans.map((l) => l.date),
      ...repayments.map((r) => r.date),
    ],
    [deposits, loans, repayments]
  );

  const { chartWeeks, listWeeks } = useMemo(
    () =>
      groupItemsByWeek(filteredDeposits, {
        cycleStart: groupProfile?.cycleStart,
        fallbackDates,
        getDate: (d) => d.date,
        getAmount: getDepositAmount,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredDeposits, groupProfile?.cycleStart, fallbackDates, selectedMemberFilter]
  );

  const visibleWeeks = selectedWeekKey
    ? listWeeks.filter((w) => w.weekKey === selectedWeekKey)
    : listWeeks;

  const hasNarrowFilter = Boolean(startDate || endDate || selectedWeekKey);
  const selectedMemberObj = selectedMemberFilter
    ? members.find((m) => m.id === selectedMemberFilter)
    : null;
  const totalFilteredDeposits = !hasNarrowFilter
    ? selectedMemberObj?.cycleStats
      ? Number(selectedMemberObj.cycleStats.totalDeposit ?? 0)
      : !selectedMemberFilter && groupProfile?.cycle?.totalDeposit !== undefined
        ? Number(groupProfile.cycle.totalDeposit ?? 0)
        : filteredDeposits.reduce((sum, d) => sum + getDepositAmount(d), 0)
    : visibleWeeks.flatMap((w) => w.items).reduce((sum, d) => sum + getDepositAmount(d), 0);

  const toggleExpand = (id) => {
    setExpandedDepositId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="space-y-4 animate-fadeIn pb-28">
      {/* Header Banner */}
      <div className="bg-emerald-800 text-white p-4 rounded-2xl shadow-sm flex items-center justify-between">
        <div>
          <h1 className="font-extrabold text-base">{t('depositsTitle')}</h1>
          <p className="text-xs text-emerald-200 mt-0.5">{t('allTimeDeposits')}</p>
        </div>
        <div className="bg-emerald-700 p-2.5 rounded-xl text-emerald-200">
          <PiggyBank className="w-6 h-6" />
        </div>
      </div>

      {/* Date Range Filter */}
      <DateRangeFilter
        startDate={startDate}
        setStartDate={setStartDate}
        endDate={endDate}
        setEndDate={setEndDate}
        onClear={() => {
          setStartDate('');
          setEndDate('');
          setSelectedWeekKey(null);
        }}
      />

      {/* Member Filter Dropdown */}
      <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-2xs flex items-center space-x-2">
        <User className="w-4 h-4 text-emerald-700 shrink-0" />
        <label className="text-xs font-bold text-slate-700 shrink-0">
          {t('memberFilterLabel')}:
        </label>
        <select
          value={selectedMemberFilter}
          onChange={(e) => {
            setSelectedMemberFilter(e.target.value);
            setSelectedWeekKey(null);
          }}
          className="w-full text-xs bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1.5 font-semibold text-slate-800 focus:ring-2 focus:ring-emerald-600 focus:outline-none min-w-0"
        >
          <option value="">
            {members.length === 0 ? t('noMembersPrompt') : `${t('allMembers')} (${members.length})`}
          </option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.hhNo})
            </option>
          ))}
        </select>
        {selectedMemberFilter && (
          <LoadingButton
            minLoaderMs={120}
            onClick={() => {
              setSelectedMemberFilter('');
              setSelectedWeekKey(null);
              toast.success(t('filterCleared'));
            }}
            spinnerClassName="w-3 h-3"
            className="text-[10px] text-slate-400 hover:text-slate-700 font-bold px-1.5 py-1 flex items-center space-x-1 cursor-pointer shrink-0"
          >
            <span>{t('clearBtn')}</span>
          </LoadingButton>
        )}
      </div>

      {members.length === 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-center text-xs text-amber-800 font-medium">
          {t('noMembersWarning')}
        </div>
      )}

      {/* Total Filtered Metric */}
      <div className="bg-emerald-50 border border-emerald-200 p-3.5 rounded-2xl flex items-center justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <span className="text-xs font-bold text-emerald-900 block">
            {t('totalDeposits')}:
          </span>
          {selectedMemberFilter && (
            <span className="text-[10px] text-emerald-700 font-medium block truncate">
              {t('memberFilterSub')}: {members.find((m) => m.id === selectedMemberFilter)?.name}
            </span>
          )}
        </div>
        <span className="text-base font-black text-emerald-800 shrink-0">
          {formatCurrency(totalFilteredDeposits)}
        </span>
      </div>

      {cycleEndState.entryDisabled ? (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3.5 flex items-start gap-2.5 text-rose-950 shadow-xs">
          <Lock className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span className="text-xs font-semibold leading-snug">{t('cycleEndedEntryDisabledBanner')}</span>
        </div>
      ) : cycleEndState.depositsPaused && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 flex items-center justify-between gap-2 text-amber-950 shadow-xs">
          <span className="text-xs font-semibold leading-snug">{t('cycleEndPausedBanner')}</span>
          <LoadingButton
            type="button"
            minLoaderMs={120}
            onClick={() => toast.info(t('payoutComingSoon'))}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 cursor-pointer"
          >
            {t('payout')}
          </LoadingButton>
        </div>
      )}

      {/* Weekly Visualization Card */}
      <WeeklyVisualization
        weeks={chartWeeks}
        selectedWeekKey={selectedWeekKey}
        onSelectWeek={setSelectedWeekKey}
        theme="emerald"
      />

      {/* Weekly Deposit Cards List */}
      <div className="space-y-4 pb-24">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
            {t('depositList')} ({visibleWeeks.reduce((s, w) => s + w.count, 0)})
          </span>
        </div>

        {visibleWeeks.length === 0 ? (
          <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400 text-xs">
            {t('noDeposits')}
          </div>
        ) : (
          visibleWeeks.map((week) => (
            <div key={week.weekKey} className="space-y-2">
              <WeekSectionHeader
                weekNumber={week.weekNumber}
                isPreCycle={week.isPreCycle}
                weekStartYMD={week.weekStartYMD}
                weekEndYMD={week.weekEndYMD}
                totalAmount={week.totalAmount}
                count={week.count}
                theme="emerald"
              />

              {week.items.map((dep) => {
                const hasMemberBreakdown =
                  Array.isArray(dep.memberDeposits) && dep.memberDeposits.length > 0;
                const isExpanded = expandedDepositId === dep.id;

                const specificMemberDep = selectedMemberFilter
                  ? dep.memberDeposits?.find((m) => m.memberId === selectedMemberFilter)
                  : null;

                return (
                  <div
                    key={dep.id}
                    className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden transition-all hover:border-emerald-300"
                  >
                    {/* Main Card Header */}
                    <div
                      onClick={() => hasMemberBreakdown && toggleExpand(dep.id)}
                      className={`p-3.5 flex items-center justify-between gap-2 ${
                        hasMemberBreakdown ? 'cursor-pointer hover:bg-slate-50/70' : ''
                      }`}
                    >
                      <div className="flex items-center space-x-3 min-w-0">
                        <div className="p-2.5 bg-emerald-100/70 text-emerald-700 rounded-xl shrink-0">
                          <PiggyBank className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-800 flex items-center flex-wrap gap-1.5">
                            <span className="truncate">{dep.note || t('note')}</span>
                            {dep.totalStamps ? (
                              <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-1.5 py-0.5 rounded-md inline-flex items-center space-x-1 shrink-0">
                                <Coins className="w-2.5 h-2.5 text-emerald-600" />
                                <span>{t('stampsCountBadge').replace('{count}', dep.totalStamps)}</span>
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-slate-400 mt-0.5">
                            <div className="flex items-center space-x-1">
                              <Calendar className="w-3 h-3 text-slate-400" />
                              <span>{formatDate(dep.date, language)}</span>
                            </div>
                            {hasMemberBreakdown && (
                              <>
                                <span>•</span>
                                <span className="text-emerald-700 font-semibold flex items-center space-x-1">
                                  <Users className="w-3 h-3" />
                                  <span>{t('membersCountUnit').replace('{count}', dep.memberDeposits.length)}</span>
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center space-x-2 shrink-0">
                        <div className="text-right">
                          <div className="text-sm font-black text-emerald-700">
                            +{formatCurrency(specificMemberDep ? specificMemberDep.amount : dep.amount)}
                          </div>
                          {specificMemberDep && (
                            <div className="text-[10px] text-slate-400">
                              {t('stampsCountBadge').replace('{count}', specificMemberDep.stamps)}
                            </div>
                          )}
                        </div>
                        {hasMemberBreakdown && (
                          <div className="text-slate-400">
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Collapsible Member Breakdown Table */}
                    {isExpanded && hasMemberBreakdown && (
                      <div className="bg-slate-50 border-t border-slate-200 p-3.5 space-y-2 animate-fadeIn">
                        <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 px-1">
                          <span className="uppercase tracking-wider">
                            {t('memberContribution')}
                          </span>
                          <span className="text-emerald-700">
                            {t('totalLabel')}: {formatCurrency(dep.amount)}
                          </span>
                        </div>

                        <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto text-xs">
                          <table className="w-full text-left border-collapse">
                            <thead>
                              <tr className="bg-slate-100 text-slate-600 text-[10px] font-bold uppercase border-b border-slate-200">
                                <th className="py-2 px-3">{t('memberCol')}</th>
                                <th className="py-2 px-2 text-center">{t('stamps')}</th>
                                <th className="py-2 px-3 text-right">{t('amountCol')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-medium">
                              {dep.memberDeposits.map((md) => (
                                <tr
                                  key={md.memberId}
                                  className={`hover:bg-slate-50 ${
                                    selectedMemberFilter === md.memberId
                                      ? 'bg-emerald-50/70 font-bold'
                                      : ''
                                  }`}
                                >
                                  <td className="py-1.5 px-3 text-slate-800">
                                    <span className="font-semibold">{md.memberName}</span>
                                  </td>
                                  <td className="py-1.5 px-2 text-center text-slate-600">
                                    <span className="inline-block bg-slate-100 px-2 py-0.5 rounded text-[11px] font-bold">
                                      {md.stamps}
                                    </span>
                                  </td>
                                  <td className="py-1.5 px-3 text-right text-emerald-700 font-bold">
                                    {formatCurrency(md.amount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Floating Add Deposit Button (disabled after Week 50; Payout inside Week 50 once submitted) */}
      {!modalOpen && (
        <div className="fixed bottom-20 left-0 right-0 max-w-md mx-auto px-4 pointer-events-none z-20 flex justify-end">
          {cycleEndState.entryDisabled ? (
            <LoadingButton
              type="button"
              minLoaderMs={120}
              onClick={() => toast.error(t('errCycleEndedEntryDisabled'))}
              className="pointer-events-auto bg-slate-300 text-slate-600 px-4 py-3 rounded-full shadow-lg flex items-center space-x-2 border border-slate-300 cursor-not-allowed opacity-90"
            >
              <Lock className="w-4 h-4" />
              <span className="text-xs font-bold pr-1">{t('pwaEntryDisabledBadge')}</span>
            </LoadingButton>
          ) : cycleEndState.depositsPaused ? (
            <LoadingButton
              type="button"
              minLoaderMs={140}
              onClick={() => toast.info(t('payoutComingSoon'))}
              className="pointer-events-auto bg-amber-600 hover:bg-amber-700 active:scale-95 text-white px-4 py-3 rounded-full shadow-2xl flex items-center space-x-2 transition-all border border-amber-400 cursor-pointer"
            >
              <Coins className="w-5 h-5" />
              <span className="text-xs font-bold pr-1">{t('payout')}</span>
            </LoadingButton>
          ) : (
            <LoadingButton
              type="button"
              minLoaderMs={140}
              onClick={() => {
                if (members.length === 0) {
                  toast.error(t('noMembersWarning'));
                  return;
                }
                setModalOpen(true);
                toast.success(`${t('addDeposit')} — ${t('modalOpened')}`);
              }}
              className="pointer-events-auto bg-emerald-800 hover:bg-emerald-900 active:scale-95 text-white px-4 py-3 rounded-full shadow-2xl flex items-center space-x-2 transition-all border border-emerald-600 cursor-pointer"
            >
              <Plus className="w-5 h-5" />
              <span className="text-xs font-bold pr-1">{t('addDeposit')}</span>
            </LoadingButton>
          )}
        </div>
      )}

      {/* Quick Action Modal */}
      <QuickActionModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        defaultMode="deposit"
      />
    </div>
  );
}
