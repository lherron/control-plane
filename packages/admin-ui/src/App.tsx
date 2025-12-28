import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider, useAuth, ToastProvider, ThemeProvider } from '@/contexts';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LoginScreen } from '@/components/auth';
import { AppShell } from '@/components/layout';
import {
  Dashboard,
  Projects,
  ProjectDetail,
  Sessions,
  SessionDetail,
  Runs,
  RunDetail,
  Bindings,
  Gateways,
  System,
  Settings,
  Catalog,
  Audit,
  Guardrails,
} from '@/views';
import { Loader2 } from 'lucide-react';

function AppContent() {
  const { isAuthenticated, isLoading } = useAuth();

  // Show loading spinner while checking auth state
  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-primary mx-auto mb-4" />
          <p className="text-sm text-muted-foreground">Connecting to control plane...</p>
        </div>
      </div>
    );
  }

  // Show login screen if not authenticated
  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  // Show main app when authenticated
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
          <Route path="/sessions" element={<Sessions />} />
          <Route path="/sessions/:sessionId" element={<SessionDetail />} />
          <Route path="/runs" element={<Runs />} />
          <Route path="/runs/:runId" element={<RunDetail />} />
          <Route path="/bindings" element={<Bindings />} />
          <Route path="/gateways" element={<Gateways />} />
          <Route path="/catalog" element={<Catalog />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/guardrails" element={<Guardrails />} />
          <Route path="/system" element={<System />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <ToastProvider>
            <AppContent />
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
