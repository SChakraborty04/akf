import React from 'react';
import { PiggyBank, HandCoins, Wallet, TrendingUp } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { formatCurrency } from '../utils/formatters';

export default function SummaryCard({ summary }) {
  const { t } = useLanguage();

  return (
    <div className="bg-gradient-to-br from-emerald-900 via-emerald-800 to-teal-900 rounded-2xl p-4 text-white shadow-lg border border-emerald-700/50 mb-5 relative overflow-hidden">
      {/* Subtle decorative background circles */}
      <div className="absolute -top-10 -right-10 w-32 h-32 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none"></div>
      <div className="absolute -bottom-10 -left-10 w-32 h-32 bg-teal-500/10 rounded-full blur-2xl pointer-events-none"></div>

      <div className="grid grid-cols-2 gap-3 relative z-10">
        {/* 1. Total Saving */}
        <div className="bg-emerald-950/50 backdrop-blur-sm p-3 rounded-xl border border-emerald-700/40">
          <div className="flex items-center space-x-1.5 text-emerald-300 text-xs mb-1 font-medium">
            <PiggyBank className="w-3.5 h-3.5 text-emerald-400" />
            <span className="truncate">{t('totalSaving')}</span>
          </div>
          <div className="text-lg font-extrabold text-white tracking-tight">
            {formatCurrency(summary.totalSaving)}
          </div>
          <div className="text-[10px] text-emerald-300/80 mt-0.5 font-medium">
            {t('groupDepositsSub')}
          </div>
        </div>

        {/* 2. Total Loan */}
        <div className="bg-emerald-950/50 backdrop-blur-sm p-3 rounded-xl border border-emerald-700/40">
          <div className="flex items-center space-x-1.5 text-amber-300 text-xs mb-1 font-medium">
            <HandCoins className="w-3.5 h-3.5 text-amber-400" />
            <span className="truncate">{t('totalLoan')}</span>
          </div>
          <div className="text-lg font-extrabold text-white tracking-tight">
            {formatCurrency(summary.totalLoan)}
          </div>
          <div className="text-[10px] text-amber-300/80 mt-0.5 font-medium">
            {summary.totalNumberOfLoans !== undefined
              ? t('loansDisbursedCount').replace('{count}', Number(summary.totalNumberOfLoans || 0))
              : t('totalDisbursedSub')}
          </div>
        </div>

        {/* 3. Avl Balance */}
        <div className="bg-emerald-950/50 backdrop-blur-sm p-3 rounded-xl border border-emerald-700/40">
          <div className="flex items-center space-x-1.5 text-cyan-300 text-xs mb-1 font-medium">
            <Wallet className="w-3.5 h-3.5 text-cyan-400" />
            <span className="truncate">{t('avlBalance')}</span>
          </div>
          <div className={`text-lg font-extrabold tracking-tight ${summary.avlBalance >= 0 ? 'text-cyan-300' : 'text-rose-400'}`}>
            {formatCurrency(summary.avlBalance)}
          </div>
          <div className="text-[10px] text-cyan-200/80 mt-0.5 font-medium">
            {t('cashInHandSub')}
          </div>
        </div>

        {/* 4. Total Outstanding */}
        <div className="bg-emerald-950/50 backdrop-blur-sm p-3 rounded-xl border border-emerald-700/40">
          <div className="flex items-center space-x-1.5 text-emerald-300 text-xs mb-1 font-medium">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
            <span className="truncate">{t('totalOutstanding')}</span>
          </div>
          <div className="text-lg font-extrabold text-emerald-300 tracking-tight">
            {formatCurrency(summary.totalOutstanding ?? 0)}
          </div>
          <div className="text-[10px] text-emerald-300/80 mt-0.5 font-medium">
            {t('outstandingPrincipalSub')}
          </div>
        </div>
      </div>

      {/* Cycle Breakdown Strip from cycles table */}
      {(summary.totalStamps !== undefined || summary.totalRepayments !== undefined) && (
        <div className="grid grid-cols-2 gap-2 mt-3 pt-3 border-t border-emerald-700/40 relative z-10 text-center">
          <div className="bg-emerald-950/40 rounded-lg px-2 py-1.5 border border-emerald-700/30">
            <div className="text-[9px] uppercase font-bold text-emerald-300/80">{t('totalStampsLabel')}</div>
            <div className="text-xs font-extrabold text-white">
              {Number(summary.totalStamps || 0).toLocaleString('en-IN')}
            </div>
          </div>
          <div className="bg-emerald-950/40 rounded-lg px-2 py-1.5 border border-emerald-700/30">
            <div className="text-[9px] uppercase font-bold text-cyan-300/80">{t('repaidTotalLabel')}</div>
            <div className="text-xs font-extrabold text-white">
              {formatCurrency(
                Number(summary.totalRepaymentsPrincipal || 0) + Number(summary.totalRepaymentsInterest || 0)
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
