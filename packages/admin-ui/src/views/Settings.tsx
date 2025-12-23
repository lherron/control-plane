import { useState } from 'react';
import {
  Settings as SettingsIcon,
  Key,
  Sun,
  Moon,
  Monitor,
  LogOut,
  Shield,
  CheckCircle,
  Copy,
  Eye,
  EyeOff,
  RefreshCw,
  Palette,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { useTheme } from '@/contexts/ThemeContext';
import { cn } from '@/lib/utils';

export function Settings() {
  const { token, logout } = useAuth();
  const toast = useToast();
  const { theme, setTheme } = useTheme();

  const [showToken, setShowToken] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [isChangingToken, setIsChangingToken] = useState(false);

  const maskedToken = token ? `${token.slice(0, 8)}${'•'.repeat(20)}${token.slice(-4)}` : '';

  const handleCopyToken = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      toast.success('Token copied to clipboard');
    } catch {
      toast.error('Failed to copy token');
    }
  };

  const handleLogout = () => {
    logout();
    toast.info('Logged out successfully');
  };

  const themeOptions = [
    { value: 'dark', label: 'Dark', icon: Moon, description: 'Dark theme for low-light environments' },
    { value: 'light', label: 'Light', icon: Sun, description: 'Light theme for bright environments' },
    { value: 'system', label: 'System', icon: Monitor, description: 'Follow system preference' },
  ] as const;

  return (
    <div className="max-w-3xl space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <SettingsIcon className="w-5 h-5" />
          Settings
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Manage your admin console preferences and authentication
        </p>
      </div>

      {/* Authentication Section */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-primary" />
          <h2 className="text-sm font-medium uppercase tracking-wider">Authentication</h2>
        </div>

        <div className="rounded-lg border border-border bg-card divide-y divide-border">
          {/* Current Token */}
          <div className="p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-sm font-medium">API Token</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Your current authentication token for the control plane
                </p>
              </div>
              <div className="flex items-center gap-1">
                <CheckCircle className="w-4 h-4 text-status-healthy" />
                <span className="text-xs text-status-healthy">Active</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex-1 px-3 py-2 bg-muted/50 rounded-md font-mono text-sm">
                {showToken ? token : maskedToken}
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowToken(!showToken)}
                title={showToken ? 'Hide token' : 'Show token'}
              >
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </Button>
              <Button variant="ghost" size="icon" onClick={handleCopyToken} title="Copy token">
                <Copy className="w-4 h-4" />
              </Button>
            </div>
          </div>

          {/* Change Token */}
          <div className="p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-sm font-medium">Change Token</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Enter a new token to switch to a different control plane or account
                </p>
              </div>
            </div>

            {isChangingToken ? (
              <div className="space-y-3">
                <input
                  type="password"
                  value={newToken}
                  onChange={(e) => setNewToken(e.target.value)}
                  placeholder="Enter new token..."
                  className="w-full px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring font-mono"
                  autoFocus
                />
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      // Would validate and switch token here
                      toast.info('Token change would be validated here');
                      setIsChangingToken(false);
                      setNewToken('');
                    }}
                    disabled={!newToken}
                  >
                    <RefreshCw className="w-4 h-4 mr-2" />
                    Switch Token
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setIsChangingToken(false);
                      setNewToken('');
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setIsChangingToken(true)}>
                <Key className="w-4 h-4 mr-2" />
                Change Token
              </Button>
            )}
          </div>

          {/* Logout */}
          <div className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-medium">Sign Out</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Clear your token and return to the login screen
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={handleLogout}>
                <LogOut className="w-4 h-4 mr-2" />
                Sign Out
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Appearance Section */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-primary" />
          <h2 className="text-sm font-medium uppercase tracking-wider">Appearance</h2>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="mb-4">
            <h3 className="text-sm font-medium">Theme</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Choose how the admin console looks
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {themeOptions.map((option) => {
              const Icon = option.icon;
              const isSelected = theme === option.value;

              return (
                <button
                  key={option.value}
                  onClick={() => setTheme(option.value)}
                  className={cn(
                    'p-4 rounded-lg border text-left transition-all',
                    isSelected
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-card hover:border-primary/30'
                  )}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <Icon className={cn('w-4 h-4', isSelected ? 'text-primary' : 'text-muted-foreground')} />
                    <span className={cn('text-sm font-medium', isSelected && 'text-primary')}>
                      {option.label}
                    </span>
                    {isSelected && <CheckCircle className="w-3 h-3 text-primary ml-auto" />}
                  </div>
                  <p className="text-xs text-muted-foreground">{option.description}</p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* About Section */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <SettingsIcon className="w-4 h-4 text-primary" />
          <h2 className="text-sm font-medium uppercase tracking-wider">About</h2>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Application</span>
              <p className="font-medium">Rex Admin Console</p>
            </div>
            <div>
              <span className="text-muted-foreground">Version</span>
              <p className="font-mono">0.1.0</p>
            </div>
            <div>
              <span className="text-muted-foreground">Environment</span>
              <p className="font-mono">{import.meta.env.MODE}</p>
            </div>
            <div>
              <span className="text-muted-foreground">API Base</span>
              <p className="font-mono text-xs truncate">
                {import.meta.env.VITE_API_BASE || window.location.origin}
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
