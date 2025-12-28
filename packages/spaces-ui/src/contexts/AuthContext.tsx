import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from 'react';
import {
  setAuthToken,
  clearAuthToken,
  testConnection,
} from '@/lib/api-client';

interface AuthState {
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
}

interface AuthContextValue extends AuthState {
  login: (token: string) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    token: null,
    isAuthenticated: false,
    isLoading: true,
    error: null,
  });

  // Check for stored token on mount (from sessionStorage for persistence across refreshes)
  useEffect(() => {
    const storedToken = sessionStorage.getItem('rex-spaces-token');
    if (storedToken) {
      setAuthToken(storedToken);
      // Verify the token is still valid
      testConnection().then((valid) => {
        if (valid) {
          setState({
            token: storedToken,
            isAuthenticated: true,
            isLoading: false,
            error: null,
          });
        } else {
          sessionStorage.removeItem('rex-spaces-token');
          clearAuthToken();
          setState({
            token: null,
            isAuthenticated: false,
            isLoading: false,
            error: null,
          });
        }
      });
    } else {
      setState((s) => ({ ...s, isLoading: false }));
    }
  }, []);

  const login = useCallback(async (token: string): Promise<boolean> => {
    setState((s) => ({ ...s, isLoading: true, error: null }));

    // Set the token temporarily for the test
    setAuthToken(token);

    const valid = await testConnection();

    if (valid) {
      sessionStorage.setItem('rex-spaces-token', token);
      setState({
        token,
        isAuthenticated: true,
        isLoading: false,
        error: null,
      });
      return true;
    } else {
      clearAuthToken();
      setState({
        token: null,
        isAuthenticated: false,
        isLoading: false,
        error: 'Invalid token or connection failed',
      });
      return false;
    }
  }, []);

  const logout = useCallback(() => {
      sessionStorage.removeItem('rex-spaces-token');
      clearAuthToken();
    setState({
      token: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
    });
  }, []);

  const clearError = useCallback(() => {
    setState((s) => ({ ...s, error: null }));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        login,
        logout,
        clearError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
