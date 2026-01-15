import { Button } from '@/components/ui/button';
import type { ProjectCode } from '@/types/api';
import { X } from 'lucide-react';
import { shortHash } from '../utils';

interface SkillResourcesModalProps {
	entry: ProjectCode;
	onClose: () => void;
}

export function SkillResourcesModal({ entry, onClose }: SkillResourcesModalProps) {
	if (entry.kind !== 'skill') return null;
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center">
			<div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={onClose} />
			<div className="relative w-full max-w-lg rounded-lg border border-border bg-card shadow-xl">
				<div className="p-6 border-b border-border flex items-center justify-between">
					<div>
						<h2 className="text-lg font-semibold">Skill Resources</h2>
						<p className="text-xs text-muted-foreground mt-1">{entry.name}</p>
					</div>
					<Button variant="ghost" size="icon" onClick={onClose}>
						<X className="w-4 h-4" />
					</Button>
				</div>
				<div className="p-6 space-y-3">
					{entry.resources && entry.resources.length > 0 ? (
						<div className="space-y-2">
							{entry.resources.map((resource) => (
								<div
									key={resource.path}
									className="rounded-md border border-border bg-muted/30 p-3 text-xs"
								>
									<div className="flex items-center justify-between">
										<span className="font-mono">{resource.path}</span>
										<span className="text-muted-foreground">{resource.sizeBytes}b</span>
									</div>
									<div className="text-[10px] text-muted-foreground mt-1">
										{shortHash(resource.contentHash)}
									</div>
								</div>
							))}
						</div>
					) : (
						<p className="text-sm text-muted-foreground">No resources tracked for this skill.</p>
					)}
					<p className="text-xs text-muted-foreground">
						Edit resources by unpacking the space and updating files in the materialized directory.
					</p>
				</div>
				<div className="p-6 border-t border-border flex justify-end">
					<Button variant="outline" onClick={onClose}>
						Close
					</Button>
				</div>
			</div>
		</div>
	);
}
