import { useState } from 'react';
import { Hexagon, Key, AlertCircle, Loader2, Lock } from 'lucide-react';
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
		<div className="min-h-screen bg-background noise flex items-center justify-center p-4">
			{/* Background pattern */}
			<div className="fixed inset-0 pattern-dots opacity-50 pointer-events-none" />

			{/* Decorative gradient orbs */}
			<div className="fixed top-1/4 left-1/4 w-96 h-96 bg-primary/5 rounded-full blur-3xl pointer-events-none" />
			<div className="fixed bottom-1/4 right-1/4 w-96 h-96 bg-primary/3 rounded-full blur-3xl pointer-events-none" />

			<div className="relative w-full max-w-md fade-in">
				{/* Logo */}
				<div className="text-center mb-8">
					<div className="relative inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/30 mb-5">
						<Hexagon className="w-10 h-10 text-primary" strokeWidth={1.5} />
						<div className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-card border-2 border-primary/30 flex items-center justify-center">
							<Lock className="w-2.5 h-2.5 text-primary" />
						</div>
					</div>
					<h1 className="font-display text-2xl font-semibold tracking-tight">
						Rex Control
					</h1>
					<p className="text-[11px] uppercase tracking-[0.2em] text-primary font-medium mt-1">
						Mission Control Console
					</p>
				</div>

				{/* Login Card */}
				<div className="rounded-xl border border-border bg-card/80 backdrop-blur-sm overflow-hidden">
					{/* Header */}
					<div className="px-6 py-4 border-b border-border bg-muted/30">
						<h2 className="font-display text-base font-medium">
							Authentication Required
						</h2>
						<p className="text-xs text-muted-foreground mt-0.5">
							Enter your admin token to access the control plane
						</p>
					</div>

					{/* Form */}
					<div className="p-6">
						<form onSubmit={handleSubmit} className="space-y-4">
							{/* Token Input */}
							<div>
								<label
									htmlFor="token"
									className="block text-xs font-medium uppercase tracking-wider text-muted-foreground mb-2"
								>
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
											'w-full pl-10 pr-4 py-3 text-sm bg-muted/50 border rounded-lg font-mono',
											'placeholder:text-muted-foreground/50',
											'focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/50',
											'transition-all duration-150',
											error ? 'border-destructive' : 'border-border'
										)}
									/>
								</div>
							</div>

							{/* Error Message */}
							{error && (
								<div className="flex items-center gap-2 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-sm text-destructive">
									<AlertCircle className="w-4 h-4 shrink-0" />
									<span>{error}</span>
								</div>
							)}

							{/* Submit Button */}
							<Button
								type="submit"
								className="w-full h-11"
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
					</div>

					{/* Footer */}
					<div className="px-6 py-4 border-t border-border bg-muted/20">
						<p className="text-[10px] text-muted-foreground text-center">
							The admin token is configured in your control-plane environment.
							<br />
							Contact your system administrator if you don't have access.
						</p>
					</div>
				</div>

				{/* Security Notice */}
				<div className="mt-5 text-center">
					<div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-muted/30 border border-border text-[10px] text-muted-foreground">
						<Lock className="w-3 h-3" />
						<span>Token stored in session memory only</span>
					</div>
				</div>
			</div>
		</div>
	);
}
