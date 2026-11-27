import React, { useState, useMemo } from 'react';
import { Building2, ChevronRight, LogOut, MapPin, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import LoadingButton from './LoadingButton';

export default function SelectShgScreen() {
  const { user, assignedGroups, selectGroup, logout } = useAuth();
  const { language, t } = useLanguage();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return assignedGroups;
    return assignedGroups.filter(
      (g) =>
        g.name?.toLowerCase().includes(q) ||
        g.hindiName?.toLowerCase().includes(q) ||
        g.village?.toLowerCase().includes(q) ||
        g.panchayat?.toLowerCase().includes(q) ||
        g.block?.toLowerCase().includes(q) ||
        g.district?.toLowerCase().includes(q)
    );
  }, [assignedGroups, query]);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col antialiased">
      <div className="max-w-md mx-auto w-full min-h-screen bg-slate-50 flex flex-col shadow-2xl border-x border-slate-200 p-4 sm:p-5">
        {/* Top Bar */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-200">
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="bg-white p-1.5 rounded-xl shadow-xs border border-emerald-200 w-10 h-10 flex items-center justify-center shrink-0">
              <img src="/logo-transparent.png" alt="AKF Logo" className="w-7 h-7 object-contain" />
            </div>
            <div className="min-w-0">
              <h1 className="font-black text-base text-slate-900 truncate">
                {t('selectShgTitle')}
              </h1>
              <p className="text-[11px] text-slate-500 font-medium truncate">
                {t('doShgsSubtitle')
                  .replace('{name}', user?.fullName || user?.username)
                  .replace('{count}', assignedGroups.length)}
              </p>
            </div>
          </div>

          <LoadingButton
            iconOnly
            onClick={() => logout()}
            className="p-2 rounded-xl bg-slate-200/80 hover:bg-rose-100 text-slate-600 hover:text-rose-700 transition-colors cursor-pointer shrink-0"
            title={t('logout')}
          >
            <LogOut className="w-4 h-4" />
          </LoadingButton>
        </div>

        {/* Search box when multiple SHGs */}
        {assignedGroups.length > 4 && (
          <div className="relative mt-4">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('searchShgPlaceholder')}
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white border border-slate-200 text-xs font-medium text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        )}

        {/* SHG Selection Cards */}
        <div className="mt-4 flex-1 overflow-y-auto space-y-2.5 pb-6">
          <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider px-1">
            {t('chooseShgPrompt').replace('{count}', filtered.length)}
          </div>

          {filtered.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-400">
              {t('noShgMatch')} &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((shg) => {
              const loc = [shg.village, shg.panchayat, shg.block, shg.district]
                .filter(Boolean)
                .join(', ');
              return (
                <button
                  key={shg.id}
                  type="button"
                  onClick={() => selectGroup(shg.id)}
                  className="w-full bg-white hover:bg-emerald-50/60 border border-slate-200 hover:border-emerald-500 rounded-2xl p-3.5 text-left flex items-center justify-between gap-3 shadow-2xs transition-all active:scale-98 cursor-pointer group"
                >
                  <div className="flex items-center space-x-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0 border border-emerald-200 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 truncate">
                        {language === 'hi' ? shg.hindiName || shg.name : shg.name}
                      </div>
                      {shg.hindiName && language !== 'hi' && (
                        <div className="text-[11px] text-slate-500 truncate">{shg.hindiName}</div>
                      )}
                      {loc && (
                        <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5 truncate">
                          <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                          <span className="truncate">{loc}</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-emerald-700 shrink-0" />
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

