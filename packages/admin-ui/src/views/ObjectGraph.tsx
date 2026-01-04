import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Share2, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ErrorBoundary';
import { useApiData } from '@/hooks';
import {
	ApiError,
	listBindings,
	listGateways,
	listProjects,
	listRuns,
	listSessions,
	listWrkqTasks,
} from '@/lib/api-client';
import { cn } from '@/lib/utils';
import type {
	Binding,
	Gateway,
	ProjectConfig,
	Run,
	SessionRecord,
	WrkqTaskListItem,
	WrkqTasksResponse,
} from '@/types/api';

type GraphNodeType =
	| 'gateway'
	| 'binding'
	| 'project'
	| 'agent-space'
	| 'session'
	| 'run'
	| 'wrkq-task';

type GraphStatus =
	| 'online'
	| 'offline'
	| 'degraded'
	| 'active'
	| 'idle'
	| 'archived'
	| 'error'
	| 'queued'
	| 'injecting'
	| 'running'
	| 'awaiting_permission'
	| 'completed'
	| 'failed'
	| 'cancelled'
	| 'draft'
	| 'open'
	| 'in_progress'
	| 'blocked'
	| 'deleted'
	| 'timed_out';

interface GraphNode {
	id: string;
	type: GraphNodeType;
	label: string;
	subtitle?: string;
	status?: GraphStatus;
	meta?: string;
	x?: number;
	y?: number;
}

interface GraphEdge {
	id: string;
	from: string;
	to: string;
	kind: string;
}

interface GraphLane {
	type: GraphNodeType;
	label: string;
	x: number;
}

interface GraphData {
	projects: ProjectConfig[];
	sessions: SessionRecord[];
	runs: Run[];
	bindings: Binding[];
	gateways: Gateway[];
	wrkq: WrkqTasksResponse | null;
	wrkqError?: string | null;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 72;
const LANE_GAP = 120;
const ROW_GAP = 18;
const PAD_X = 40;
const PAD_TOP = 48;
const PAD_BOTTOM = 40;
const LABEL_HEIGHT = 20;

const TYPE_ORDER: GraphNodeType[] = [
	'gateway',
	'binding',
	'project',
	'agent-space',
	'session',
	'run',
	'wrkq-task',
];

const TYPE_LABELS: Record<GraphNodeType, string> = {
	gateway: 'Gateway',
	binding: 'Binding',
	project: 'Project',
	'agent-space': 'Agent Space',
	session: 'Session',
	run: 'Run',
	'wrkq-task': 'WRKQ Task',
};

const TYPE_STYLES: Record<GraphNodeType, { border: string; bg: string; accent: string }> = {
	gateway: {
		border: 'border-sky-500/40',
		bg: 'bg-sky-500/10',
		accent: 'text-sky-400',
	},
	binding: {
		border: 'border-violet-500/40',
		bg: 'bg-violet-500/10',
		accent: 'text-violet-400',
	},
	project: {
		border: 'border-primary/40',
		bg: 'bg-primary/10',
		accent: 'text-primary',
	},
	'agent-space': {
		border: 'border-amber-500/40',
		bg: 'bg-amber-500/10',
		accent: 'text-amber-500',
	},
	session: {
		border: 'border-emerald-500/40',
		bg: 'bg-emerald-500/10',
		accent: 'text-emerald-500',
	},
	run: {
		border: 'border-fuchsia-500/40',
		bg: 'bg-fuchsia-500/10',
		accent: 'text-fuchsia-400',
	},
	'wrkq-task': {
		border: 'border-rose-500/40',
		bg: 'bg-rose-500/10',
		accent: 'text-rose-400',
	},
};

const STATUS_DOT: Record<string, string> = {
	online: 'bg-status-healthy',
	offline: 'bg-muted-foreground',
	degraded: 'bg-status-warning',
	active: 'bg-status-active',
	idle: 'bg-muted-foreground',
	archived: 'bg-muted-foreground',
	error: 'bg-status-error',
	queued: 'bg-status-warning',
	injecting: 'bg-status-active',
	running: 'bg-status-active',
	awaiting_permission: 'bg-status-warning',
	completed: 'bg-status-healthy',
	failed: 'bg-status-error',
	cancelled: 'bg-muted-foreground',
	draft: 'bg-muted-foreground',
	open: 'bg-status-active',
	in_progress: 'bg-status-warning',
	blocked: 'bg-status-error',
	deleted: 'bg-muted-foreground',
	timed_out: 'bg-status-error',
};

const sanitizeLabel = (value: string | undefined | null) => value?.trim() || '-';

const normalizeStatusLabel = (value: string | undefined) =>
	value ? value.replace(/_/g, ' ') : undefined;

const formatConversationLabel = (binding: Binding) => {
	const conv = binding.conversation;
	if (conv.kind === 'discord') {
		const channel = conv.channelId ? `#${conv.channelId}` : 'Discord';
		return conv.threadId ? `${channel} / thread` : channel;
	}
	if (conv.kind === 'terminal') return 'Terminal';
	return conv.kind;
};

const taskProjectId = (task: WrkqTaskListItem): string | null => {
	return (
		task.cp_project_id ??
		task.projectId ??
		task.project?.slug ??
		task.project?.id ??
		null
	);
};

const matchesQuery = (node: GraphNode, query: string) => {
	const haystack = [
		node.label,
		node.subtitle,
		node.meta,
		TYPE_LABELS[node.type],
		node.id,
	]
		.filter(Boolean)
		.join(' ')
		.toLowerCase();
	return haystack.includes(query);
};

const safeCall = async <T,>(promise: Promise<T>, fallback: T) => {
	try {
		return await promise;
	} catch (error) {
		if (error instanceof ApiError && error.isUnauthorized) {
			throw error;
		}
		return fallback;
	}
};

export function ObjectGraph() {
	const [searchQuery, setSearchQuery] = useState('');
	const [projectFilter, setProjectFilter] = useState('all');
	const [runLimit, setRunLimit] = useState(160);
	const [taskLimit, setTaskLimit] = useState(160);
	const [taskFilter, setTaskFilter] = useState<'active' | 'all'>('active');
	const [linkedTasksOnly, setLinkedTasksOnly] = useState(true);
	const [visibleTypes, setVisibleTypes] = useState<Record<GraphNodeType, boolean>>({
		gateway: true,
		binding: true,
		project: true,
		'agent-space': true,
		session: true,
		run: true,
		'wrkq-task': true,
	});
	const [hoveredNode, setHoveredNode] = useState<string | null>(null);
	const skipRefetch = useRef(true);

	const includeWrkq = visibleTypes['wrkq-task'];

	const { data, isLoading, error, refetch, isRefetching } = useApiData<GraphData>(
		async () => {
			const [projects, sessions, runs, bindings] = await Promise.all([
				listProjects(),
				listSessions(),
				listRuns({ limit: runLimit }),
				listBindings(),
			]);
			const gateways = await safeCall(listGateways(), [] as Gateway[]);
			let wrkq: WrkqTasksResponse | null = null;
			let wrkqError: string | null = null;
			if (includeWrkq) {
				try {
					wrkq = await listWrkqTasks({
						filter: taskFilter,
						limit: taskLimit,
						sort: 'updated_at',
						direction: 'desc',
					});
				} catch (err) {
					if (err instanceof ApiError && err.isUnauthorized) throw err;
					wrkqError = err instanceof Error ? err.message : 'WRKQ unavailable';
				}
			}
			return {
				projects,
				sessions,
				runs,
				bindings,
				gateways,
				wrkq,
				wrkqError,
			};
		},
		{ immediate: true }
	);

	useEffect(() => {
		if (skipRefetch.current) {
			skipRefetch.current = false;
			return;
		}
		refetch();
	}, [includeWrkq, runLimit, taskLimit, taskFilter, refetch]);

	const graph = useMemo(() => {
		if (!data) {
			return {
				nodes: [] as GraphNode[],
				edges: [] as GraphEdge[],
				lanes: [] as GraphLane[],
				width: 0,
				height: 0,
				matches: new Set<string>(),
				counts: {} as Record<GraphNodeType, { total: number; visible: number }>,
			};
		}

		const selectedProjects =
			projectFilter === 'all'
				? data.projects
				: data.projects.filter((project) => project.projectId === projectFilter);
		const projectIds = new Set(selectedProjects.map((project) => project.projectId));
		const sessions = data.sessions.filter((session) => projectIds.has(session.projectId));
		const runs = data.runs.filter((run) => projectIds.has(run.projectId));
		const bindings = data.bindings.filter((binding) => projectIds.has(binding.projectId));
		const gateways =
			projectFilter === 'all'
				? data.gateways
				: data.gateways.filter((gateway) =>
						bindings.some((binding) => binding.gatewayId === gateway.gatewayId)
					);

		const agentSpaces = new Set<string>();
		for (const project of selectedProjects) {
			project.agentSpaces?.forEach((space) => agentSpaces.add(space));
		}

		let tasks = data.wrkq?.tasks ?? [];
		if (linkedTasksOnly) {
			tasks = tasks.filter(
				(task) => task.cp_project_id || task.cp_run_id || task.cp_session_id
			);
		}
		if (projectIds.size > 0) {
			tasks = tasks.filter((task) => {
				const pid = taskProjectId(task);
				return pid ? projectIds.has(pid) : projectFilter === 'all';
			});
		}

		const nodes: GraphNode[] = [];
		const edges: GraphEdge[] = [];
		const edgeIds = new Set<string>();

		const addEdge = (from: string, to: string, kind: string) => {
			const id = `${from}::${to}::${kind}`;
			if (edgeIds.has(id)) return;
			edgeIds.add(id);
			edges.push({ id, from, to, kind });
		};

		const gatewayId = (id: string) => `gateway:${id}`;
		const bindingId = (id: string) => `binding:${id}`;
		const projectId = (id: string) => `project:${id}`;
		const agentSpaceId = (name: string) => `agent-space:${name}`;
		const sessionId = (id: string) => `session:${id}`;
		const runId = (id: string) => `run:${id}`;
		const taskId = (id: string) => `wrkq-task:${id}`;

		for (const gateway of gateways) {
			nodes.push({
				id: gatewayId(gateway.gatewayId),
				type: 'gateway',
				label: gateway.gatewayId,
				subtitle: gateway.kind,
				status: gateway.status,
			});
		}

		for (const binding of bindings) {
			nodes.push({
				id: bindingId(binding.bindingId),
				type: 'binding',
				label: formatConversationLabel(binding),
				subtitle: binding.bindingId,
				meta: binding.projectId,
			});
			addEdge(gatewayId(binding.gatewayId), bindingId(binding.bindingId), 'routes');
			addEdge(bindingId(binding.bindingId), projectId(binding.projectId), 'binds');
			if (binding.sessionId) {
				addEdge(bindingId(binding.bindingId), sessionId(binding.sessionId), 'pins');
			}
		}

		for (const project of selectedProjects) {
			nodes.push({
				id: projectId(project.projectId),
				type: 'project',
				label: project.projectId,
				subtitle: project.rootDir,
				meta: project.agentSpaces?.length ? `${project.agentSpaces.length} spaces` : undefined,
			});
		}

		for (const space of agentSpaces) {
			nodes.push({
				id: agentSpaceId(space),
				type: 'agent-space',
				label: space,
				subtitle: 'agent-space',
			});
		}

		for (const project of selectedProjects) {
			project.agentSpaces?.forEach((space) => {
				addEdge(projectId(project.projectId), agentSpaceId(space), 'composes');
			});
		}

		for (const session of sessions) {
			nodes.push({
				id: sessionId(session.sessionId),
				type: 'session',
				label: session.name || session.sessionId,
				subtitle: session.sessionId,
				status: session.status,
			});
			addEdge(projectId(session.projectId), sessionId(session.sessionId), 'owns');
		}

		for (const run of runs) {
			nodes.push({
				id: runId(run.runId),
				type: 'run',
				label: run.ui?.title || run.runId,
				subtitle: run.runId,
				status: run.status,
			});
			if (run.sessionId) {
				addEdge(sessionId(run.sessionId), runId(run.runId), 'executes');
			} else {
				addEdge(projectId(run.projectId), runId(run.runId), 'executes');
			}
		}

		for (const task of tasks) {
			nodes.push({
				id: taskId(task.uuid),
				type: 'wrkq-task',
				label: task.title,
				subtitle: task.id,
				status: task.state,
				meta: task.projectName ?? task.project?.title,
			});
			const pid = taskProjectId(task);
			if (pid) {
				addEdge(projectId(pid), taskId(task.uuid), 'tracks');
			}
			if (task.cp_session_id) {
				addEdge(sessionId(task.cp_session_id), taskId(task.uuid), 'tracks');
			}
			if (task.cp_run_id) {
				addEdge(runId(task.cp_run_id), taskId(task.uuid), 'tracks');
			}
		}

		const totals = TYPE_ORDER.reduce<Record<GraphNodeType, { total: number; visible: number }>>(
			(acc, type) => {
				acc[type] = { total: 0, visible: 0 };
				return acc;
			},
			{} as Record<GraphNodeType, { total: number; visible: number }>
		);
		for (const node of nodes) {
			totals[node.type].total += 1;
		}

		const visibleNodes = nodes.filter((node) => visibleTypes[node.type]);
		const visibleNodeIds = new Set(visibleNodes.map((node) => node.id));
		let visibleEdges = edges.filter(
			(edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)
		);

		const query = searchQuery.trim().toLowerCase();
		let matches = new Set<string>();
		let filteredNodes = visibleNodes;

		if (query) {
			matches = new Set(
				visibleNodes.filter((node) => matchesQuery(node, query)).map((node) => node.id)
			);
			const expanded = new Set(matches);
			for (const edge of visibleEdges) {
				if (matches.has(edge.from) || matches.has(edge.to)) {
					expanded.add(edge.from);
					expanded.add(edge.to);
				}
			}
			filteredNodes = visibleNodes.filter((node) => expanded.has(node.id));
			visibleEdges = visibleEdges.filter(
				(edge) => expanded.has(edge.from) && expanded.has(edge.to)
			);
		}

		for (const node of filteredNodes) {
			totals[node.type].visible += 1;
		}

		const laneTypes = TYPE_ORDER.filter((type) =>
			filteredNodes.some((node) => node.type === type)
		);
		const lanes: GraphLane[] = laneTypes.map((type, index) => ({
			type,
			label: TYPE_LABELS[type],
			x: PAD_X + index * (NODE_WIDTH + LANE_GAP),
		}));

		const grouped = new Map<GraphNodeType, GraphNode[]>();
		for (const node of filteredNodes) {
			const list = grouped.get(node.type) ?? [];
			list.push(node);
			grouped.set(node.type, list);
		}

		let maxRows = 1;
		for (const nodesInLane of grouped.values()) {
			nodesInLane.sort((a, b) => a.label.localeCompare(b.label));
			maxRows = Math.max(maxRows, nodesInLane.length);
		}

		const nodeStartY = PAD_TOP + LABEL_HEIGHT;
		const height =
			nodeStartY + maxRows * NODE_HEIGHT + (maxRows - 1) * ROW_GAP + PAD_BOTTOM;
		const width =
			lanes.length * NODE_WIDTH +
			Math.max(0, lanes.length - 1) * LANE_GAP +
			PAD_X * 2;

		const positionedNodes = filteredNodes.map((node) => {
			const laneIndex = laneTypes.indexOf(node.type);
			const laneNodes = grouped.get(node.type) ?? [];
			const rowIndex = laneNodes.findIndex((item) => item.id === node.id);
			return {
				...node,
				x: PAD_X + laneIndex * (NODE_WIDTH + LANE_GAP),
				y: nodeStartY + rowIndex * (NODE_HEIGHT + ROW_GAP),
			};
		});

		return {
			nodes: positionedNodes,
			edges: visibleEdges,
			lanes,
			width,
			height,
			matches,
			counts: totals,
		};
	}, [data, projectFilter, visibleTypes, searchQuery, linkedTasksOnly]);

	const connectedNodes = useMemo(() => {
		if (!hoveredNode) return new Set<string>();
		const connected = new Set<string>([hoveredNode]);
		for (const edge of graph.edges) {
			if (edge.from === hoveredNode || edge.to === hoveredNode) {
				connected.add(edge.from);
				connected.add(edge.to);
			}
		}
		return connected;
	}, [hoveredNode, graph.edges]);

	const nodeById = useMemo(
		() => new Map(graph.nodes.map((node) => [node.id, node])),
		[graph.nodes]
	);

	const wrkqSummary = data?.wrkq
	? `${data.wrkq.totalOpenTasks ?? data.wrkq.tasks.length} open / ${
				data.wrkq.projectCount ?? data.projects.length
			} projects`
	: null;

	if (isLoading && !data) {
		return (
			<div className="space-y-6">
				<div className="flex items-center justify-between">
					<div className="space-y-2">
						<div className="h-6 w-48 bg-muted/40 rounded animate-pulse" />
						<div className="h-4 w-72 bg-muted/30 rounded animate-pulse" />
					</div>
					<div className="h-9 w-28 bg-muted/40 rounded animate-pulse" />
				</div>
				<div className="h-[520px] rounded-lg border border-border bg-muted/20 animate-pulse" />
			</div>
		);
	}

	if (error) {
		return (
			<InlineError
				title="Failed to load object graph"
				message={error.message}
				onRetry={refetch}
			/>
		);
	}

	if (!data) {
		return null;
	}

	return (
		<div className="space-y-6">
			<div className="flex flex-wrap items-start justify-between gap-4">
				<div>
					<h1 className="font-display text-xl font-semibold tracking-tight">
						Control Plane Object Graph
					</h1>
					<p className="text-sm text-muted-foreground mt-0.5">
						DAG view of active gateways, projects, sessions, runs, and WRKQ tasks
					</p>
				</div>
				<div className="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						onClick={refetch}
						disabled={isRefetching}
					>
						<RefreshCw className={cn('w-4 h-4 mr-2', isRefetching && 'animate-spin')} />
						{isRefetching ? 'Refreshing' : 'Refresh'}
					</Button>
				</div>
			</div>

			{data.wrkqError && (
				<div className="rounded-lg border border-status-warning/40 bg-status-warning/10 px-4 py-3 text-sm">
					<strong className="text-status-warning">WRKQ unavailable:</strong>{' '}
					<span className="text-muted-foreground">{data.wrkqError}</span>
				</div>
			)}

			<div className="flex flex-wrap items-center gap-4">
				<div className="relative">
					<Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
					<input
						type="text"
						placeholder="Search nodes..."
						value={searchQuery}
						onChange={(event) => setSearchQuery(event.target.value)}
						className="w-64 pl-9 pr-4 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
					/>
				</div>
				<div className="flex items-center gap-2">
					<span className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
						Project
					</span>
					<select
						value={projectFilter}
						onChange={(event) => setProjectFilter(event.target.value)}
						className="px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
					>
						<option value="all">All Projects</option>
						{data.projects.map((project) => (
							<option key={project.projectId} value={project.projectId}>
								{project.projectId}
							</option>
						))}
					</select>
				</div>
				<div className="flex items-center gap-2">
					<span className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
						Run Limit
					</span>
					<input
						type="number"
						min={10}
						max={500}
						value={runLimit}
						onChange={(event) =>
							setRunLimit(Math.max(10, Math.min(500, Number(event.target.value) || 10)))
						}
						className="w-24 px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
					/>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-3">
				<div className="flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-muted-foreground">
					<SlidersHorizontal className="w-3 h-3" />
					<span>Layers</span>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{TYPE_ORDER.map((type) => (
						<button
							key={type}
							onClick={() =>
								setVisibleTypes((prev) => ({ ...prev, [type]: !prev[type] }))
							}
							className={cn(
								'px-3 py-1.5 text-xs font-medium rounded border transition-colors',
								visibleTypes[type]
									? cn('text-foreground', TYPE_STYLES[type].border, TYPE_STYLES[type].bg)
									: 'border-border text-muted-foreground hover:text-foreground'
							)}
						>
							{TYPE_LABELS[type]}
						</button>
					))}
				</div>
			</div>

			{includeWrkq && (
				<div className="flex flex-wrap items-center gap-4">
					<div className="flex items-center gap-2">
						<span className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
							WRKQ
						</span>
						<select
							value={taskFilter}
							onChange={(event) =>
								setTaskFilter(event.target.value as 'active' | 'all')
							}
							className="px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
						>
							<option value="active">Active</option>
							<option value="all">All States</option>
						</select>
					</div>
					<div className="flex items-center gap-2">
						<span className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
							Task Limit
						</span>
						<input
							type="number"
							min={10}
							max={500}
							value={taskLimit}
							onChange={(event) =>
								setTaskLimit(Math.max(10, Math.min(500, Number(event.target.value) || 10)))
							}
							className="w-24 px-3 py-2 text-sm bg-input border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
						/>
					</div>
					<button
						onClick={() => setLinkedTasksOnly((prev) => !prev)}
						className={cn(
							'px-3 py-1.5 text-xs font-medium rounded border transition-colors',
							linkedTasksOnly
								? 'border-primary/40 bg-primary/10 text-primary'
								: 'border-border text-muted-foreground hover:text-foreground'
						)}
					>
						Linked Only
					</button>
					{wrkqSummary && (
						<div className="text-xs text-muted-foreground flex items-center gap-2">
							<Share2 className="w-3 h-3 text-primary" />
							<span>{wrkqSummary}</span>
						</div>
					)}
				</div>
			)}

			<div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
				{TYPE_ORDER.map((type) => (
					<div
						key={type}
						className={cn(
							'rounded-lg border px-3 py-2 text-xs',
							TYPE_STYLES[type].border,
							TYPE_STYLES[type].bg
						)}
					>
						<div className="flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
							<span>{TYPE_LABELS[type]}</span>
							<span className={TYPE_STYLES[type].accent}>
								{graph.counts[type]?.visible ?? 0}
							</span>
						</div>
						<div className="mt-1 text-[11px] text-muted-foreground">
							of {graph.counts[type]?.total ?? 0}
						</div>
					</div>
				))}
			</div>

			<div className="rounded-xl border border-border bg-card/60 p-4 overflow-auto">
				{graph.nodes.length === 0 ? (
					<div className="h-[320px] flex items-center justify-center text-muted-foreground text-sm">
						No nodes match the current filters.
					</div>
				) : (
					<div
						className="relative"
						style={{ width: graph.width, height: graph.height }}
					>
						<svg
							className="absolute inset-0 pointer-events-none"
							width={graph.width}
							height={graph.height}
							viewBox={`0 0 ${graph.width} ${graph.height}`}
						>
							{graph.edges.map((edge) => {
								const from = nodeById.get(edge.from);
								const to = nodeById.get(edge.to);
								if (!from || !to) return null;
								const startX = (from.x ?? 0) + NODE_WIDTH;
								const startY = (from.y ?? 0) + NODE_HEIGHT / 2;
								const endX = (to.x ?? 0);
								const endY = (to.y ?? 0) + NODE_HEIGHT / 2;
								const curve = Math.max(60, (endX - startX) * 0.5);
								const path = `M ${startX} ${startY} C ${startX + curve} ${startY}, ${
									endX - curve
								} ${endY}, ${endX} ${endY}`;
								const isActive =
									hoveredNode && (edge.from === hoveredNode || edge.to === hoveredNode);
								return (
									<path
										key={edge.id}
										d={path}
										fill="none"
										className={cn(
											'stroke-[1.5]',
											isActive ? 'stroke-primary/70' : 'stroke-muted-foreground/30'
										)}
									/>
								);
							})}
						</svg>

						{graph.lanes.map((lane) => (
							<div
								key={lane.type}
								className="absolute text-[10px] uppercase tracking-[0.3em] text-muted-foreground"
								style={{ left: lane.x, top: PAD_TOP - LABEL_HEIGHT }}
							>
								{lane.label}
							</div>
						))}

						{graph.nodes.map((node) => {
							const style = TYPE_STYLES[node.type];
							const isMatch = graph.matches.has(node.id);
							const isActive = hoveredNode === node.id;
							const isConnected =
								hoveredNode !== null ? connectedNodes.has(node.id) : true;
							const statusDot = node.status ? STATUS_DOT[node.status] : undefined;

							return (
								<div
									key={node.id}
									onMouseEnter={() => setHoveredNode(node.id)}
									onMouseLeave={() => setHoveredNode(null)}
									className={cn(
										'absolute rounded-lg border px-3 py-2 shadow-sm transition-all',
										style.border,
										style.bg,
										!isConnected && 'opacity-40',
										isActive && 'ring-2 ring-primary/40',
										isMatch && 'ring-2 ring-primary/60'
									)}
									style={{
										left: node.x,
										top: node.y,
										width: NODE_WIDTH,
										height: NODE_HEIGHT,
									}}
								>
									<div className="flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
										<span>{TYPE_LABELS[node.type]}</span>
										{node.status && (
											<span className="flex items-center gap-1 text-[9px]">
												<span
													className={cn(
														'h-1.5 w-1.5 rounded-full',
														statusDot ?? 'bg-muted-foreground'
													)}
												/>
												<span>{normalizeStatusLabel(node.status)}</span>
											</span>
										)}
									</div>
									<div className="mt-1 text-sm font-medium truncate">
										{sanitizeLabel(node.label)}
									</div>
									<div className="text-xs text-muted-foreground truncate">
										{sanitizeLabel(node.subtitle)}
									</div>
									{node.meta && (
										<div className="text-[10px] text-muted-foreground truncate">
											{node.meta}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
