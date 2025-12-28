import { useState } from 'react';
import { Copy, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/contexts/ToastContext';

export function CopyButton({ text, label }: { text: string; label?: string }) {
	const [copied, setCopied] = useState(false);
	const toast = useToast();

	const handleCopy = async () => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
			toast.success(label ? `${label} copied` : 'Copied');
		} catch {
			toast.error('Copy failed');
		}
	};

	return (
		<Button
			variant="ghost"
			size="icon-sm"
			onClick={handleCopy}
			aria-label={label ? `Copy ${label}` : 'Copy'}
		>
			{copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
		</Button>
	);
}
