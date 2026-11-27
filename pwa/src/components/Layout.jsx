import React from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Header from './Header';
import BottomNav from './BottomNav';
import IOSInstallPrompt from './IOSInstallPrompt';
import SelectShgScreen from './SelectShgScreen';

export default function Layout() {
  const location = useLocation();
  const { needsGroupSelection } = useAuth();
  const isLoginPage = location.pathname === '/login';

  if (!isLoginPage && needsGroupSelection) {
    return <SelectShgScreen />;
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col antialiased selection:bg-emerald-500 selection:text-white">
      <div className="max-w-md mx-auto w-full min-h-screen bg-slate-50 flex flex-col relative pb-20 shadow-2xl border-x border-slate-200">
        {!isLoginPage && <Header />}

        <main className="flex-1 px-4 py-4 overflow-y-auto">
          <Outlet />
        </main>

        {!isLoginPage && <BottomNav />}
        <IOSInstallPrompt />
      </div>
    </div>
  );
}
