import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { AppShell } from './components/AppShell';
import { Skeleton } from './components/ui';
import { ModeProvider } from './lib/mode';
import { HomePage } from './pages/HomePage';
import { TripPage } from './pages/TripPage';

const LabPage = React.lazy(() => import('./pages/LabPage'));
const HowPage = React.lazy(() => import('./pages/HowPage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
    },
  },
});

function LazyFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-12 w-64" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ModeProvider>
          <AppShell>
            <React.Suspense fallback={<LazyFallback />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/t/:id" element={<TripPage />} />
                <Route path="/lab" element={<LabPage />} />
                <Route path="/how" element={<HowPage />} />
                <Route path="/about" element={<HowPage />} />
                <Route path="*" element={<HomePage />} />
              </Routes>
            </React.Suspense>
          </AppShell>
        </ModeProvider>
      </BrowserRouter>
      <Toaster position="top-right" richColors />
    </QueryClientProvider>
  );
}
