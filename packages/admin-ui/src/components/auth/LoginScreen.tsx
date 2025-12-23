import { useState } from 'react';
import { Terminal, Key, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';

export function LoginScreen() {
  const { login, isLoading, error, clearError } = useAuth();
  const [token, setToken] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    await login(token.trim());
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      {/* Background grid pattern */}
      <div className="fixed inset-0 grid-pattern opacity-30 pointer-events-none" />

      <div className="relative w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-xl bg-primary/10 border border-primary/30 mb-4">
            <Terminal className="w-8 h-8 text-primary" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Rex Control</h1>
          <p className="text-sm text-muted-foreground mt-1">Mission Control Console</p>
        </div>

        {/* Login Card */}
        <div className="rounded-lg border border-border bg-card p-6">
          <div className="mb-6">
            <h2 className="text-lg font-medium">Authentication Required</h2>
            <p className="text-sm text-muted-foreground mt-1">
              Enter your admin token to access the control plane
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Token Input */}
            <div>
              <label htmlFor="token" className="block text-sm font-medium mb-2">
                Admin Token
              </label>
              <div className="relative">
                <Key className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <input
                  id="token"
                  type="password"
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (error) clearError();
                  }}
                  placeholder="Enter x-rex-token"
                  autoComplete="off"
                  className={cn(
                    'w-full pl-10 pr-4 py-2.5 text-sm bg-input border rounded-md font-mono',
                    'focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent',
                    error ? 'border-destructive' : 'border-border'
                  )}
                />
              </div>
            </div>

            {/* Error Message */}
            {error && (
              <div className="flex items-center gap-2 p-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Submit Button */}
            <Button
              type="submit"
              className="w-full"
              disabled={!token.trim() || isLoading}
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Connecting...
                </>
              ) : (
                'Connect to Control Plane'
              )}
            </Button>
          </form>

          {/* Help Text */}
          <div className="mt-6 pt-4 border-t border-border">
            <p className="text-xs text-muted-foreground">
              The admin token is configured in your control-plane environment.
              Contact your system administrator if you don't have access.
            </p>
          </div>
        </div>

        {/* Security Notice */}
        <div className="mt-4 text-center">
          <p className="text-xs text-muted-foreground">
            Token is stored in session memory only and cleared on browser close
          </p>
        </div>
      </div>
    </div>
  );
}
