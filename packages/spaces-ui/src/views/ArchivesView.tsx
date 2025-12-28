import { useState } from 'react';
import { Archive, ShieldCheck, UploadCloud } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useApiMutation } from '@/hooks';
import { packArchive, unpackArchive, validateArchive } from '@/lib/api-client';

export function ArchivesView() {
	const [packSpace, setPackSpace] = useState('');
	const [packOutput, setPackOutput] = useState('');
	const [packResult, setPackResult] = useState<string | null>(null);

	const [validatePath, setValidatePath] = useState('');
	const [validateResult, setValidateResult] = useState<string | null>(null);

	const [unpackPath, setUnpackPath] = useState('');
	const [unpackSpace, setUnpackSpace] = useState('');
	const [overwrite, setOverwrite] = useState(false);
	const [unpackResult, setUnpackResult] = useState<string | null>(null);

	const { mutate: doPack, isPending: packing } = useApiMutation(packArchive);
	const { mutate: doValidate, isPending: validating } = useApiMutation(validateArchive);
	const { mutate: doUnpack, isPending: unpacking } = useApiMutation(unpackArchive);

	return (
		<div className="space-y-6">
			<div>
				<h2 className="font-display text-2xl font-semibold">Archives</h2>
				<p className="text-sm text-muted-foreground">Pack and validate .aspk archives.</p>
			</div>

			<div className="grid gap-4 lg:grid-cols-3">
				<div className="pane-surface">
					<div className="pane-header"><Archive className="w-4 h-4" /> Pack</div>
					<div className="p-4 space-y-3">
						<input
							value={packSpace}
							onChange={(event) => setPackSpace(event.target.value)}
							placeholder="space name"
							className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm"
						/>
						<input
							value={packOutput}
							onChange={(event) => setPackOutput(event.target.value)}
							placeholder="/tmp/space.aspk (optional)"
							className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
						/>
						<Button
							onClick={async () => {
								const result = await doPack({ space: packSpace, outputPath: packOutput || undefined });
								setPackResult(result?.archivePath ?? null);
							}}
							disabled={!packSpace || packing}
						>
							Pack
						</Button>
						{packResult && <div className="text-xs text-muted-foreground">Saved to {packResult}</div>}
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header"><ShieldCheck className="w-4 h-4" /> Validate</div>
					<div className="p-4 space-y-3">
						<input
							value={validatePath}
							onChange={(event) => setValidatePath(event.target.value)}
							placeholder="/tmp/space.aspk"
							className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
						/>
						<Button
							onClick={async () => {
								const result = await doValidate({ archivePath: validatePath });
								setValidateResult(result?.valid ? 'valid' : result?.error ?? 'invalid');
							}}
							disabled={!validatePath || validating}
						>
							Validate
						</Button>
						{validateResult && <div className="text-xs text-muted-foreground">{validateResult}</div>}
					</div>
				</div>

				<div className="pane-surface">
					<div className="pane-header"><UploadCloud className="w-4 h-4" /> Unpack</div>
					<div className="p-4 space-y-3">
						<input
							value={unpackPath}
							onChange={(event) => setUnpackPath(event.target.value)}
							placeholder="/tmp/space.aspk"
							className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm font-mono"
						/>
						<input
							value={unpackSpace}
							onChange={(event) => setUnpackSpace(event.target.value)}
							placeholder="space name"
							className="w-full px-3 py-2 rounded-md border border-border bg-muted/30 text-sm"
						/>
						<label className="flex items-center gap-2 text-xs text-muted-foreground">
							<input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
							Overwrite if exists
						</label>
						<Button
							onClick={async () => {
								const result = await doUnpack({ archivePath: unpackPath, space: unpackSpace, overwrite });
								setUnpackResult(result?.outputDir ?? null);
							}}
							disabled={!unpackPath || !unpackSpace || unpacking}
						>
							Unpack
						</Button>
						{unpackResult && <div className="text-xs text-muted-foreground">Unpacked to {unpackResult}</div>}
					</div>
				</div>
			</div>
		</div>
	);
}
