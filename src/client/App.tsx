import React, { useEffect, useState } from 'react';
import {
  BrowserRouter,
  NavLink,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import {
  CheckCircle2,
  CloudOff,
  FolderOpen,
  Images,
  Lock,
  Package,
  PlusCircle,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
} from 'lucide-react';
import {
  apiFetch,
  isServerReachable,
  onConnectivityChange,
  onUnauthorized,
} from './lib/api';
import {
  flushOutboxAndSync,
  getLastSyncedAt,
  onOutboxChange,
} from './db/offline';
import { SearchPage } from './pages/SearchPage';
import { LocationsPage } from './pages/LocationsPage';
import { QuickAddPage } from './pages/QuickAddPage';
import { ItemDetailPage } from './pages/ItemDetailPage';
import { TagResolvePage } from './pages/TagResolvePage';
import { SettingsPage } from './pages/SettingsPage';
import { RemoteCameraPage } from './pages/RemoteCameraPage';
import { BulkImportPage } from './pages/BulkImportPage';
import { OWN_COMPANION_STORAGE_KEY } from './components/PhoneCameraPanel';
import type { CompanionSessionInfo } from '../shared/types';

const AppShell: React.FC = () => {
  const location = useLocation();
  const [needsPin, setNeedsPin] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [online, setOnline] = useState(isServerReachable());
  const [outboxCount, setOutboxCount] = useState(0);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [activeCompanion, setActiveCompanion] =
    useState<CompanionSessionInfo | null>(null);

  useEffect(() => {
    const unsubAuth = onUnauthorized(() => setNeedsPin(true));
    const unsubConn = onConnectivityChange((state) => setOnline(state));
    const unsubOutbox = onOutboxChange((count) => setOutboxCount(count));

    apiFetch<{ authenticated: boolean; pinEnabled: boolean }>(
      '/api/auth/status'
    )
      .then((res) => {
        if (res.pinEnabled && !res.authenticated) {
          setNeedsPin(true);
        } else {
          void triggerSync();
        }
      })
      .catch(() => {
        getLastSyncedAt().then(setLastSync);
      });

    const handleWindowOnline = () => {
      void triggerSync();
    };
    window.addEventListener('online', handleWindowOnline);

    return () => {
      unsubAuth();
      unsubConn();
      unsubOutbox();
      window.removeEventListener('online', handleWindowOnline);
    };
  }, []);

  // Poll lightly for active laptop companion camera requests so an open iPhone shows a 1-tap banner
  useEffect(() => {
    if (needsPin || !online) {
      setActiveCompanion(null);
      return;
    }

    let cancelled = false;
    const checkCompanion = async () => {
      if (document.visibilityState === 'hidden') return;
      if (location.pathname.startsWith('/camera/')) {
        setActiveCompanion(null);
        return;
      }
      try {
        const res = await apiFetch<{ session: CompanionSessionInfo | null }>(
          '/api/companion/active',
          { timeoutMs: 4000 }
        );
        if (cancelled) return;
        const ownId = sessionStorage.getItem(OWN_COMPANION_STORAGE_KEY);
        if (res.session && res.session.id !== ownId) {
          setActiveCompanion(res.session);
        } else {
          setActiveCompanion(null);
        }
      } catch {
        if (!cancelled) setActiveCompanion(null);
      }
    };

    void checkCompanion();
    const timer = setInterval(checkCompanion, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [needsPin, online, location.pathname]);

  const triggerSync = async () => {
    setSyncing(true);
    try {
      await flushOutboxAndSync();
      const ts = await getLastSyncedAt();
      setLastSync(ts);
    } finally {
      setSyncing(false);
    }
  };

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ pin: pinInput }),
      });
      setNeedsPin(false);
      setPinInput('');
      void triggerSync();
    } catch (err) {
      setPinError((err as Error).message || 'Invalid PIN');
    }
  };

  if (needsPin) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <form
          onSubmit={handlePinLogin}
          className="w-full max-w-xs p-6 rounded-3xl bg-slate-900 border border-slate-800 space-y-4 text-center shadow-2xl"
        >
          <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7 text-amber-400" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">My Stuff</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Enter your PIN or shared password
            </p>
          </div>

          <input
            type="password"
            autoFocus
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            placeholder="••••"
            className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 text-center text-lg tracking-widest text-slate-100 focus:outline-none focus:border-amber-500"
          />

          {pinError && <p className="text-xs text-rose-400">{pinError}</p>}

          <button
            type="submit"
            className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm"
          >
            Unlock
          </button>
        </form>
      </div>
    );
  }

  const desktopNavItems = [
    { to: '/', label: 'Search & Items', icon: Search, end: true },
    { to: '/locations', label: 'Places & Boxes', icon: FolderOpen },
    { to: '/quick-add', label: 'Quick Add Item', icon: PlusCircle },
    { to: '/bulk-import', label: 'Bulk Photo Import', icon: Images },
    { to: '/scan', label: 'Scan Sticker / EAN', icon: QrCode },
    { to: '/settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-950 text-slate-100 flex flex-col md:flex-row">
      {/* Desktop / Laptop Left Sidebar Navigation (md and up) */}
      <aside className="no-print hidden md:flex md:flex-col md:w-60 lg:w-64 md:shrink-0 border-r border-slate-800/90 bg-slate-950/95 sticky top-0 h-screen">
        <div className="px-5 py-5 border-b border-slate-900">
          <NavLink to="/" className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
              <Package className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <div className="font-bold text-base tracking-tight text-slate-100">
                My Stuff
              </div>
              <div className="text-[11px] text-slate-400">
                Personal Home Inventory
              </div>
            </div>
          </NavLink>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {desktopNavItems.map((nav) => {
            const Icon = nav.icon;
            return (
              <NavLink
                key={nav.to}
                to={nav.to}
                end={nav.end}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                    isActive
                      ? 'bg-amber-500 text-slate-950 font-semibold shadow-sm'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{nav.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-900 space-y-2 text-xs">
          {online ? (
            <div className="flex items-center justify-between text-slate-400">
              <span className="inline-flex items-center gap-1.5 text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Vault Connected
              </span>
              <button
                type="button"
                onClick={triggerSync}
                title="Sync offline cache"
                className="p-1.5 rounded-lg hover:bg-slate-900 text-slate-400 hover:text-slate-200"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={triggerSync}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-950/80 border border-amber-600/50 text-amber-300"
            >
              <CloudOff className="w-3.5 h-3.5" />
              Offline Snapshot
            </button>
          )}

          {outboxCount > 0 && (
            <button
              type="button"
              onClick={triggerSync}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-sky-950 border border-sky-700/60 text-sky-300"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`}
              />
              {outboxCount} queued changes
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Compact Header (hidden on desktop) */}
      <header className="no-print md:hidden border-b border-slate-900 px-4 py-2.5 flex items-center justify-between w-full">
        <NavLink to="/" className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
            <Package className="w-4 h-4 text-amber-400" />
          </div>
          <span className="font-bold text-sm tracking-tight text-slate-100">
            My Stuff
          </span>
        </NavLink>

        <div className="flex items-center gap-2">
          {!online && (
            <button
              type="button"
              onClick={triggerSync}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-950/80 border border-amber-600/50 text-[11px] text-amber-300"
              title={
                lastSync
                  ? `Using cached phone snapshot from ${new Date(
                      lastSync
                    ).toLocaleString()}`
                  : 'Offline mode'
              }
            >
              <CloudOff className="w-3 h-3" />
              Offline
            </button>
          )}

          {outboxCount > 0 && (
            <button
              type="button"
              onClick={triggerSync}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-950 border border-sky-700/60 text-[11px] text-sky-300"
            >
              <RefreshCw
                className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`}
              />
              {outboxCount} queued
            </button>
          )}
        </div>
      </header>

      {/* Adaptive Main Workspace */}
      <main className="flex-1 min-w-0 w-full max-w-7xl mx-auto px-3.5 sm:px-5 md:px-7 lg:px-10 pt-2 md:pt-6 pb-24 md:pb-12">
        {activeCompanion && !location.pathname.startsWith('/camera/') && (
          <NavLink
            to={`/camera/${encodeURIComponent(activeCompanion.id)}`}
            className="no-print mb-4 p-3 rounded-2xl bg-emerald-500 text-slate-950 font-semibold text-xs flex items-center justify-between gap-2 shadow-lg shadow-emerald-500/20 animate-pulse"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Smartphone className="w-4 h-4 shrink-0" />
              <span className="truncate">
                Laptop waiting for camera ({activeCompanion.label})
              </span>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-950 text-emerald-300 font-bold shrink-0">
              Open Camera →
            </span>
          </NavLink>
        )}

        <Routes location={location}>
          <Route path="/" element={<SearchPage />} />
          <Route path="/locations" element={<LocationsPage />} />
          <Route path="/quick-add" element={<QuickAddPage />} />
          <Route path="/bulk-import" element={<BulkImportPage />} />
          <Route path="/items/:id" element={<ItemDetailPage />} />
          <Route path="/scan" element={<TagResolvePage />} />
          <Route path="/t/:code" element={<TagResolvePage />} />
          <Route path="/camera/:sessionId" element={<RemoteCameraPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>

      {/* Mobile Bottom Navigation Bar (hidden on desktop md+) */}
      <nav className="no-print md:hidden fixed bottom-0 inset-x-0 z-30 bg-slate-950/95 backdrop-blur-md border-t border-slate-800/90 pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-5 items-center px-2 py-1.5">
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium ${
                isActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
              }`
            }
          >
            <Search className="w-5 h-5" />
            <span>Search</span>
          </NavLink>

          <NavLink
            to="/locations"
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium ${
                isActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
              }`
            }
          >
            <FolderOpen className="w-5 h-5" />
            <span>Places</span>
          </NavLink>

          <NavLink
            to="/quick-add"
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1 rounded-2xl text-[11px] font-semibold ${
                isActive ? 'text-amber-300' : 'text-amber-400'
              }`
            }
          >
            <div className="w-10 h-10 rounded-2xl bg-amber-500 text-slate-950 flex items-center justify-center shadow-md shadow-amber-500/20">
              <PlusCircle className="w-6 h-6" />
            </div>
          </NavLink>

          <NavLink
            to="/scan"
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium ${
                isActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
              }`
            }
          >
            <QrCode className="w-5 h-5" />
            <span>Scan</span>
          </NavLink>

          <NavLink
            to="/settings"
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium ${
                isActive ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
              }`
            }
          >
            <Settings className="w-5 h-5" />
            <span>Settings</span>
          </NavLink>
        </div>
      </nav>
    </div>
  );
};

export const App: React.FC = () => (
  <BrowserRouter>
    <AppShell />
  </BrowserRouter>
);
