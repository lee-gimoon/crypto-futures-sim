import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/common/ProtectedRoute';
import { ToastContainer } from './components/common/ToastContainer';
import { CopilotDrawer } from './components/copilot/CopilotDrawer';
import { TopNav } from './components/layout/TopNav';
import { startWsBridge } from './lib/ws-bridge';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { LoginPage } from './pages/LoginPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { RegisterPage } from './pages/RegisterPage';
import { TradePage } from './pages/TradePage';
import { useAuthStore } from './stores/auth-store';
import { useMarketStore } from './stores/market-store';

export function App() {
  useEffect(() => {
    void useAuthStore.getState().fetchMe();
    void useMarketStore.getState().loadInitialMarket();
    const stopBridge = startWsBridge();
    return () => {
      stopBridge();
    };
  }, []);

  return (
    <BrowserRouter>
      <div className="min-h-screen bg-[#0B0E11] text-[#EAECEF]">
        <TopNav />
        <main>
          <Routes>
            <Route path="/" element={<Navigate to="/trade/BTCUSDT" replace />} />
            <Route path="/trade/:symbol" element={<TradePage />} />
            <Route
              path="/portfolio"
              element={
                <ProtectedRoute>
                  <PortfolioPage />
                </ProtectedRoute>
              }
            />
            <Route path="/leaderboard" element={<LeaderboardPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="*" element={<Navigate to="/trade/BTCUSDT" replace />} />
          </Routes>
        </main>
        <CopilotDrawer />
        <ToastContainer />
      </div>
    </BrowserRouter>
  );
}
