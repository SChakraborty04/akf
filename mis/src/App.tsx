import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { api } from './api/client';
import type { NavPage } from './components/Sidebar';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { BrandLogo } from './components/BrandLogo';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { ShgListPage } from './pages/ShgListPage';
import { FinancePage } from './pages/FinancePage';
import { MasterPage } from './pages/MasterPage';
import { SettingsPage } from './pages/SettingsPage';
import type { DashboardKPIs, LocationHierarchy, MISUser, SHGGroup } from './types';

const EMPTY_KPIS: DashboardKPIs = {
  totalGroups: 0,
  totalMembers: 0,
  totalActivePortfolio: 0,
  activeLoansCount: 0,
  totalSavingsCollected: 0,
  totalStamps: 0,
  totalLoansDisbursed: 0,
  totalRepaymentsPrincipal: 0,
  totalRepaymentsInterest: 0,
  totalCashInBox: 0,
  pendingApprovals: {
    totalCount: 0,
    totalAmount: 0,
    depositsCount: 0,
    loansCount: 0,
  },
};

const EMPTY_LOCATIONS: LocationHierarchy = {
  states: [],
  districts: [],
  blocks: [],
  panchayats: [],
  villages: [],
  hierarchy: {},
  villageHierarchy: {},
  villageMap: {},
};

export const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<MISUser | null>(() => api.getUser());
  const [activePage, setActivePage] = useState<NavPage>('home');
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [hasLoadedData, setHasLoadedData] = useState<boolean>(() => {
    const u = api.getUser();
    return Boolean(u && api.getCachedBootstrap(u.id));
  });
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('mis_sidebar_collapsed') === 'true';
  });

  const handleToggleSidebar = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('mis_sidebar_collapsed', String(next));
      return next;
    });
  };

  // App-level Shared Data (hydrates immediately from per-user cache when available)
  const [kpis, setKpis] = useState<DashboardKPIs>(() => {
    const u = api.getUser();
    return api.getCachedBootstrap(u?.id)?.dashboard?.kpis ?? EMPTY_KPIS;
  });

  const [districtDistribution, setDistrictDistribution] = useState<{ district: string; groupCount: number }[]>(() => {
    const u = api.getUser();
    return api.getCachedBootstrap(u?.id)?.dashboard?.districtDistribution ?? [];
  });

  const [groups, setGroups] = useState<SHGGroup[]>(() => {
    const u = api.getUser();
    return api.getCachedBootstrap(u?.id)?.groups ?? [];
  });

  const [locationHierarchy, setLocationHierarchy] = useState<LocationHierarchy>(() => {
    const u = api.getUser();
    return api.getCachedBootstrap(u?.id)?.locations ?? EMPTY_LOCATIONS;
  });

  const loadAllData = useCallback(async (userOverride?: MISUser | null) => {
    const targetUser = userOverride ?? currentUser;
    if (!targetUser || !api.getToken()) return;

    setIsRefreshing(true);
    setSyncError(null);
    try {
      const payload = await api.getBootstrap();
      if (payload?.dashboard?.kpis) setKpis(payload.dashboard.kpis);
      if (payload?.dashboard?.districtDistribution) {
        setDistrictDistribution(payload.dashboard.districtDistribution);
      }
      if (Array.isArray(payload?.groups)) setGroups(payload.groups);
      if (payload?.locations) setLocationHierarchy(payload.locations);

      api.saveCachedBootstrap(targetUser.id, payload);
      setHasLoadedData(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sync latest data from server';
      console.warn('[MIS App] Sync failed, preserving existing data:', err);
      setSyncError(msg);
    } finally {
      setIsRefreshing(false);
    }
  }, [currentUser]);

  // Register auto-logout when refresh token expires or is revoked
  useEffect(() => {
    api.setOnAuthExpired(() => {
      setCurrentUser(null);
      setHasLoadedData(false);
      setSyncError(null);
      setKpis(EMPTY_KPIS);
      setDistrictDistribution([]);
      setGroups([]);
      setLocationHierarchy(EMPTY_LOCATIONS);
    });
    return () => api.setOnAuthExpired(null);
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    const cached = api.getCachedBootstrap(currentUser.id);
    if (cached) {
      setKpis(cached.dashboard?.kpis ?? EMPTY_KPIS);
      setDistrictDistribution(cached.dashboard?.districtDistribution ?? []);
      setGroups(cached.groups ?? []);
      setLocationHierarchy(cached.locations ?? EMPTY_LOCATIONS);
      setHasLoadedData(true);
    } else {
      setHasLoadedData(false);
      setKpis(EMPTY_KPIS);
      setDistrictDistribution([]);
      setGroups([]);
      setLocationHierarchy(EMPTY_LOCATIONS);
    }
    loadAllData(currentUser);
  }, [currentUser?.id]);

  const handleGroupDeleted = useCallback((deletedId: string) => {
    setGroups((prev) => prev.filter((g) => g.id !== deletedId));
    const u = api.getUser();
    if (u?.id) {
      const cached = api.getCachedBootstrap(u.id);
      if (cached) {
        api.saveCachedBootstrap(u.id, {
          ...cached,
          groups: (cached.groups || []).filter((g) => g.id !== deletedId),
        });
      }
    }
  }, []);

  const handleLogout = () => {
    api.logout();
    setCurrentUser(null);
    setHasLoadedData(false);
    setSyncError(null);
    setKpis(EMPTY_KPIS);
    setDistrictDistribution([]);
    setGroups([]);
    setLocationHierarchy(EMPTY_LOCATIONS);
  };

  const handleNavigate = (page: NavPage) => {
    setActivePage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // If user is not authenticated, display the Admin Login Page
  if (!currentUser) {
    return (
      <LoginPage
        onLoginSuccess={(user) => {
          setCurrentUser(user);
        }}
      />
    );
  }

  const isInitialLoading = isRefreshing && !hasLoadedData;

  return (
    <div className="flex min-h-screen bg-slate-950 font-sans text-slate-100 antialiased selection:bg-indigo-500 selection:text-white">
      {/* Fixed Left Navigation Sidebar */}
      <Sidebar
        activePage={activePage}
        onSelectPage={handleNavigate}
        pendingApprovalsCount={kpis.pendingApprovals.totalCount}
        currentUser={currentUser}
        onLogout={handleLogout}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 transition-all duration-300">
        <Header
          activePage={activePage}
          onRefresh={() => loadAllData()}
          isRefreshing={isRefreshing}
          pendingCount={kpis.pendingApprovals.totalCount}
          onViewApprovals={() => handleNavigate('finance')}
          currentUser={currentUser}
          onLogout={handleLogout}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
        />

        {/* Page Content Container */}
        <main className="flex-1 p-6 sm:p-8 max-w-7xl w-full mx-auto">
          {syncError && (
            <div className="mb-6 bg-rose-950/70 border border-rose-500/40 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-rose-100">
              <div className="flex items-center gap-2.5 text-xs font-medium">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>Sync issue: {syncError}{hasLoadedData ? ' (showing last synced data)' : ''}</span>
              </div>
              <button
                type="button"
                onClick={() => loadAllData()}
                disabled={isRefreshing}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Retry</span>
              </button>
            </div>
          )}

          {isInitialLoading && activePage === 'home' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 animate-pulse">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="bg-white/90 rounded-2xl p-6 h-40 border border-slate-200/80" />
              ))}
            </div>
          ) : (
            <>
              {activePage === 'home' && (
                <HomePage
                  kpis={kpis}
                  districtDistribution={districtDistribution}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'shg-list' && (
                <ShgListPage
                  groups={groups}
                  locationHierarchy={locationHierarchy}
                  onRefresh={() => loadAllData()}
                  onGroupDeleted={handleGroupDeleted}
                  onOpenCreateModal={() => handleNavigate('master')}
                />
              )}

              {activePage === 'finance' && (
                <FinancePage
                  locationHierarchy={locationHierarchy}
                  onRefreshData={() => loadAllData()}
                />
              )}

              {activePage === 'master' && (
                <MasterPage
                  onRefresh={() => loadAllData()}
                  onGroupDeleted={handleGroupDeleted}
                />
              )}

              {activePage === 'settings' && <SettingsPage />}
            </>
          )}
        </main>

        {/* Footer */}
        <footer className="border-t border-slate-900 bg-slate-950/80 px-8 py-4 text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BrandLogo size="xs" />
            <span>SHG Central MIS Engine v2.4</span>
            <span className="text-slate-700">•</span>
            <span>
              Signed in as: <strong className="text-slate-300 font-semibold">{currentUser.fullName || currentUser.username}</strong> ({currentUser.role})
            </span>
          </div>
          <div>All financial transactions cryptographically signed & immutable</div>
        </footer>
      </div>
    </div>
  );
};

export default App;
