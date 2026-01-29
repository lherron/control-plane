/**
 * HarnessProcessManager: Orchestrates harness process lifecycle and runtime bindings.
 *
 * This service manages:
 * - Harness process creation and status transitions
 * - Tmux pane bindings with validation
 * - Ghostty surface bindings with 1:1 uniqueness enforcement
 * - Session runtime event emission for process lifecycle changes
 *
 * Binding Rules (from spec):
 * - If ioMode != 'pty': MUST NOT have tmuxPane or ghosttySurfaceId
 * - If ioMode == 'pty': MAY have tmuxPane (reattach metadata)
 * - If ioMode == 'pty' AND interactionMode != 'nonInteractive': MAY have ghosttySurfaceId
 */

import type {
	ExecTargetRef,
	GhosttySurfaceBoundEvent,
	GhosttySurfaceId,
	GhosttySurfaceUnboundEvent,
	HarnessFrontend,
	HarnessProcess,
	HarnessProcessExitedEvent,
	HarnessProcessId,
	HarnessProcessStartedEvent,
	InteractionMode,
	IoMode,
	ProcessStatus,
	ProjectId,
	ProviderDomain,
	RexSessionEvent,
	SessionId,
	SessionRecord,
	TmuxPaneBoundEvent,
	TmuxPaneRef,
	TmuxPaneUnboundEvent,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	CreateHarnessProcessOptions,
	IHarnessProcessRepository,
	ISessionRepository,
} from './repository-interfaces.js';

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Types
// =============================================================================

/** Event emitter callback type */
export type EmitRexEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: string,
	sessionId?: SessionId,
) => void;

/** Dependencies for HarnessProcessManager */
export interface HarnessProcessManagerDeps {
	harnessProcessRepo: IHarnessProcessRepository;
	sessionRepo: ISessionRepository;
	emitRexEvent: EmitRexEvent;
}

/** Options for creating a harness process */
export interface CreateProcessOptions {
	sessionId: SessionId;
	projectId: ProjectId;
	provider: ProviderDomain;
	frontend: HarnessFrontend;
	continuationKey?: string;
	interactionMode: InteractionMode;
	ioMode: IoMode;
	execTarget: ExecTargetRef;
	nativeHandle?: string;
	tmuxPane?: TmuxPaneRef;
	ghosttySurfaceId?: GhosttySurfaceId;
}

/** Options for binding a tmux pane */
export interface BindTmuxPaneOptions {
	sessionId: SessionId;
	projectId: ProjectId;
	tmuxPane: TmuxPaneRef;
	/** Optional: bind to specific process (otherwise binds to session's active process) */
	harnessProcessId?: HarnessProcessId;
}

/** Options for binding a ghostty surface */
export interface BindGhosttySurfaceOptions {
	sessionId: SessionId;
	projectId: ProjectId;
	ghosttySurfaceId: GhosttySurfaceId;
	/** Optional: bind to specific process (otherwise binds to session's active process) */
	harnessProcessId?: HarnessProcessId;
}

/** Result of a binding operation */
export interface BindingResult {
	success: boolean;
	error?: string;
	/** Previous session that was unbound (for ghostty surface uniqueness) */
	previousSessionId?: SessionId;
}

// =============================================================================
// Validation Errors
// =============================================================================

export class HarnessProcessError extends Error {
	constructor(
		message: string,
		public readonly code: string,
	) {
		super(message);
		this.name = 'HarnessProcessError';
	}
}

// =============================================================================
// HarnessProcessManager Class
// =============================================================================

export class HarnessProcessManager {
	constructor(private readonly deps: HarnessProcessManagerDeps) {}

	// =========================================================================
	// Process Lifecycle
	// =========================================================================

	/**
	 * Create a new harness process and bind it to the session.
	 * Emits 'harness_process_started' event.
	 */
	createProcess(options: CreateProcessOptions): HarnessProcess {
		// Validate binding rules before creation
		this.validateBindings(options.ioMode, options.interactionMode, {
			tmuxPane: options.tmuxPane,
			ghosttySurfaceId: options.ghosttySurfaceId,
		});

		// Handle ghostty surface uniqueness - unbind from previous session if needed
		if (options.ghosttySurfaceId) {
			this.handleGhosttySurfaceUniqueness(
				options.ghosttySurfaceId,
				options.sessionId,
				options.projectId,
			);
		}

		// Create the process record
		const createOpts: CreateHarnessProcessOptions = {
			sessionId: options.sessionId,
			projectId: options.projectId,
			provider: options.provider,
			frontend: options.frontend,
			continuationKey: options.continuationKey,
			interactionMode: options.interactionMode,
			ioMode: options.ioMode,
			execTarget: options.execTarget,
			nativeHandle: options.nativeHandle,
			status: 'starting',
			tmuxPane: options.tmuxPane,
			ghosttySurfaceId: options.ghosttySurfaceId,
		};

		const process = this.deps.harnessProcessRepo.createProcess(createOpts);

		// Update session's active harness process
		this.deps.sessionRepo.updateActiveHarnessProcess(options.sessionId, process.processId);

		// Update session's active bindings if provided
		if (options.tmuxPane) {
			this.deps.sessionRepo.updateActiveTmuxPane(options.sessionId, options.tmuxPane);
		}
		if (options.ghosttySurfaceId) {
			this.deps.sessionRepo.updateActiveGhosttySurface(options.sessionId, options.ghosttySurfaceId);
		}

		// Emit harness_process_started event
		const startedEvent: HarnessProcessStartedEvent = {
			type: 'harness_process_started',
			harnessProcessId: process.processId,
			provider: process.provider,
			frontend: process.frontend,
			interactionMode: process.interactionMode,
			ioMode: process.ioMode,
			execTarget: process.execTarget,
		};
		this.deps.emitRexEvent(options.projectId, startedEvent, undefined, options.sessionId);

		log.info('harness_process_manager.process_created', {
			message: 'Harness process created',
			trace: { sessionId: options.sessionId, projectId: options.projectId },
			data: {
				processId: process.processId,
				provider: process.provider,
				frontend: process.frontend,
				interactionMode: process.interactionMode,
				ioMode: process.ioMode,
			},
		});

		return process;
	}

	/**
	 * Mark a process as running.
	 * Called when the process has successfully started.
	 */
	markProcessRunning(processId: HarnessProcessId): HarnessProcess {
		const process = this.deps.harnessProcessRepo.updateProcessStatus(processId, 'running');

		log.debug('harness_process_manager.process_running', {
			message: 'Harness process marked as running',
			data: { processId, sessionId: process.sessionId },
		});

		return process;
	}

	/**
	 * Mark a process as exited.
	 * Clears session's active harness process and emits 'harness_process_exited' event.
	 */
	markProcessExited(
		processId: HarnessProcessId,
		exitCode?: number,
		exitedAt?: number,
	): HarnessProcess {
		const process = this.deps.harnessProcessRepo.updateProcessExited(processId, exitCode, exitedAt);

		// Get current session to check if this is the active process
		const session = this.deps.sessionRepo.getSession(process.sessionId);
		if (session?.active?.harnessProcessId === processId) {
			// Clear active process from session (but keep tmux/ghostty bindings for reattach)
			this.deps.sessionRepo.updateActiveHarnessProcess(process.sessionId, null);
		}

		// Emit harness_process_exited event
		const exitedEvent: HarnessProcessExitedEvent = {
			type: 'harness_process_exited',
			harnessProcessId: processId,
			exitCode: process.exitCode,
		};
		this.deps.emitRexEvent(process.projectId, exitedEvent, undefined, process.sessionId);

		log.info('harness_process_manager.process_exited', {
			message: 'Harness process exited',
			trace: { sessionId: process.sessionId, projectId: process.projectId },
			data: { processId, exitCode: process.exitCode },
		});

		return process;
	}

	/**
	 * Update process status.
	 */
	updateProcessStatus(processId: HarnessProcessId, status: ProcessStatus): HarnessProcess {
		return this.deps.harnessProcessRepo.updateProcessStatus(processId, status);
	}

	/**
	 * Update process native handle (PID or remote handle).
	 */
	updateNativeHandle(processId: HarnessProcessId, nativeHandle: string): HarnessProcess {
		return this.deps.harnessProcessRepo.updateProcess(processId, { nativeHandle });
	}

	// =========================================================================
	// Tmux Pane Binding
	// =========================================================================

	/**
	 * Bind a tmux pane to a session (and optionally to a specific process).
	 * Validates ioMode requirements and emits 'tmux_pane_bound' event.
	 */
	bindTmuxPane(options: BindTmuxPaneOptions): BindingResult {
		const { sessionId, projectId, tmuxPane, harnessProcessId } = options;

		// Get the target process if specified
		let process: HarnessProcess | undefined;
		if (harnessProcessId) {
			process = this.deps.harnessProcessRepo.getProcess(harnessProcessId);
			if (!process) {
				return { success: false, error: `Process not found: ${harnessProcessId}` };
			}

			// Validate ioMode for process binding
			if (process.ioMode !== 'pty') {
				return {
					success: false,
					error: `Cannot bind tmux pane: process ioMode is '${process.ioMode}', must be 'pty'`,
				};
			}

			// Update process with tmux pane
			this.deps.harnessProcessRepo.updateProcess(harnessProcessId, { tmuxPane });
		}

		// Update session's active tmux pane
		this.deps.sessionRepo.updateActiveTmuxPane(sessionId, tmuxPane);

		// Emit tmux_pane_bound event
		const boundEvent: TmuxPaneBoundEvent = {
			type: 'tmux_pane_bound',
			tmuxPane,
		};
		this.deps.emitRexEvent(projectId, boundEvent, undefined, sessionId);

		log.info('harness_process_manager.tmux_pane_bound', {
			message: 'Tmux pane bound to session',
			trace: { sessionId, projectId },
			data: { tmuxPane, processId: harnessProcessId },
		});

		return { success: true };
	}

	/**
	 * Unbind a tmux pane from a session.
	 * Emits 'tmux_pane_unbound' event.
	 */
	unbindTmuxPane(sessionId: SessionId, projectId: ProjectId): BindingResult {
		const session = this.deps.sessionRepo.getSession(sessionId);
		if (!session?.active?.tmuxPane) {
			return { success: false, error: 'No tmux pane bound to session' };
		}

		const tmuxPane = session.active.tmuxPane;

		// Clear from session
		this.deps.sessionRepo.updateActiveTmuxPane(sessionId, null);

		// Clear from active process if any
		if (session.active.harnessProcessId) {
			this.deps.harnessProcessRepo.updateProcess(session.active.harnessProcessId, {
				tmuxPane: null,
			});
		}

		// Emit tmux_pane_unbound event
		const unboundEvent: TmuxPaneUnboundEvent = {
			type: 'tmux_pane_unbound',
			tmuxPane,
		};
		this.deps.emitRexEvent(projectId, unboundEvent, undefined, sessionId);

		log.info('harness_process_manager.tmux_pane_unbound', {
			message: 'Tmux pane unbound from session',
			trace: { sessionId, projectId },
			data: { tmuxPane },
		});

		return { success: true };
	}

	// =========================================================================
	// Ghostty Surface Binding
	// =========================================================================

	/**
	 * Bind a ghostty surface to a session (and optionally to a specific process).
	 * Enforces 1:1 uniqueness - unbinds from previous session if needed.
	 * Validates ioMode and interactionMode requirements.
	 * Emits 'ghostty_surface_bound' event.
	 */
	bindGhosttySurface(options: BindGhosttySurfaceOptions): BindingResult {
		const { sessionId, projectId, ghosttySurfaceId, harnessProcessId } = options;

		// Get the target process if specified
		let process: HarnessProcess | undefined;
		if (harnessProcessId) {
			process = this.deps.harnessProcessRepo.getProcess(harnessProcessId);
			if (!process) {
				return { success: false, error: `Process not found: ${harnessProcessId}` };
			}

			// Validate binding rules for process
			if (process.ioMode !== 'pty') {
				return {
					success: false,
					error: `Cannot bind ghostty surface: process ioMode is '${process.ioMode}', must be 'pty'`,
				};
			}
			if (process.interactionMode === 'nonInteractive') {
				return {
					success: false,
					error: `Cannot bind ghostty surface: process interactionMode is 'nonInteractive'`,
				};
			}
		}

		// Handle 1:1 uniqueness - unbind from previous session
		const previousSessionId = this.handleGhosttySurfaceUniqueness(
			ghosttySurfaceId,
			sessionId,
			projectId,
		);

		// Update process with ghostty surface if specified
		if (harnessProcessId) {
			this.deps.harnessProcessRepo.updateProcess(harnessProcessId, { ghosttySurfaceId });
		}

		// Update session's active ghostty surface
		this.deps.sessionRepo.updateActiveGhosttySurface(sessionId, ghosttySurfaceId);

		// Emit ghostty_surface_bound event
		const boundEvent: GhosttySurfaceBoundEvent = {
			type: 'ghostty_surface_bound',
			ghosttySurfaceId,
		};
		this.deps.emitRexEvent(projectId, boundEvent, undefined, sessionId);

		log.info('harness_process_manager.ghostty_surface_bound', {
			message: 'Ghostty surface bound to session',
			trace: { sessionId, projectId },
			data: { ghosttySurfaceId, processId: harnessProcessId, previousSessionId },
		});

		return { success: true, previousSessionId };
	}

	/**
	 * Unbind a ghostty surface from a session.
	 * Emits 'ghostty_surface_unbound' event.
	 */
	unbindGhosttySurface(sessionId: SessionId, projectId: ProjectId): BindingResult {
		const session = this.deps.sessionRepo.getSession(sessionId);
		if (!session?.active?.ghosttySurfaceId) {
			return { success: false, error: 'No ghostty surface bound to session' };
		}

		const ghosttySurfaceId = session.active.ghosttySurfaceId;

		// Clear from session
		this.deps.sessionRepo.updateActiveGhosttySurface(sessionId, null);

		// Clear from active process if any
		if (session.active.harnessProcessId) {
			this.deps.harnessProcessRepo.updateProcess(session.active.harnessProcessId, {
				ghosttySurfaceId: null,
			});
		}

		// Emit ghostty_surface_unbound event
		const unboundEvent: GhosttySurfaceUnboundEvent = {
			type: 'ghostty_surface_unbound',
			ghosttySurfaceId,
		};
		this.deps.emitRexEvent(projectId, unboundEvent, undefined, sessionId);

		log.info('harness_process_manager.ghostty_surface_unbound', {
			message: 'Ghostty surface unbound from session',
			trace: { sessionId, projectId },
			data: { ghosttySurfaceId },
		});

		return { success: true };
	}

	// =========================================================================
	// Query Methods
	// =========================================================================

	/**
	 * Get a harness process by ID.
	 */
	getProcess(processId: HarnessProcessId): HarnessProcess | undefined {
		return this.deps.harnessProcessRepo.getProcess(processId);
	}

	/**
	 * List processes for a session.
	 */
	listProcessesForSession(
		sessionId: SessionId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[] {
		return this.deps.harnessProcessRepo.listProcessesForSession(sessionId, options);
	}

	/**
	 * List processes for a project.
	 */
	listProcessesForProject(
		projectId: ProjectId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[] {
		return this.deps.harnessProcessRepo.listProcessesForProject(projectId, options);
	}

	/**
	 * Find process by ghostty surface ID.
	 */
	findByGhosttySurface(ghosttySurfaceId: GhosttySurfaceId): HarnessProcess | undefined {
		return this.deps.harnessProcessRepo.findByGhosttySurface(ghosttySurfaceId);
	}

	/**
	 * Get the active process for a session.
	 */
	getActiveProcess(sessionId: SessionId): HarnessProcess | undefined {
		const session = this.deps.sessionRepo.getSession(sessionId);
		if (!session?.active?.harnessProcessId) return undefined;
		return this.deps.harnessProcessRepo.getProcess(session.active.harnessProcessId);
	}

	// =========================================================================
	// Private Helpers
	// =========================================================================

	/**
	 * Validate binding rules based on ioMode and interactionMode.
	 */
	private validateBindings(
		ioMode: IoMode,
		interactionMode: InteractionMode,
		bindings: { tmuxPane?: TmuxPaneRef; ghosttySurfaceId?: GhosttySurfaceId },
	): void {
		// Rule: If ioMode != 'pty', MUST NOT have tmuxPane or ghosttySurfaceId
		if (ioMode !== 'pty') {
			if (bindings.tmuxPane) {
				throw new HarnessProcessError(
					`Cannot have tmux pane binding with ioMode '${ioMode}' (must be 'pty')`,
					'invalid_binding',
				);
			}
			if (bindings.ghosttySurfaceId) {
				throw new HarnessProcessError(
					`Cannot have ghostty surface binding with ioMode '${ioMode}' (must be 'pty')`,
					'invalid_binding',
				);
			}
		}

		// Rule: If interactionMode == 'nonInteractive', MUST NOT have ghosttySurfaceId
		if (interactionMode === 'nonInteractive' && bindings.ghosttySurfaceId) {
			throw new HarnessProcessError(
				`Cannot have ghostty surface binding with interactionMode 'nonInteractive'`,
				'invalid_binding',
			);
		}
	}

	/**
	 * Handle ghostty surface 1:1 uniqueness.
	 * If the surface is already bound to another session, unbind it first.
	 * Returns the previous session ID if unbound.
	 */
	private handleGhosttySurfaceUniqueness(
		ghosttySurfaceId: GhosttySurfaceId,
		targetSessionId: SessionId,
		projectId: ProjectId,
	): SessionId | undefined {
		// Check if any process has this surface
		const existingProcess = this.deps.harnessProcessRepo.findByGhosttySurface(ghosttySurfaceId);
		if (existingProcess && existingProcess.sessionId !== targetSessionId) {
			// Unbind from the other session
			const previousSessionId = existingProcess.sessionId;

			// Clear from the other process
			this.deps.harnessProcessRepo.updateProcess(existingProcess.processId, {
				ghosttySurfaceId: null,
			});

			// Clear from the other session
			this.deps.sessionRepo.updateActiveGhosttySurface(previousSessionId, null);

			// Emit unbound event for the other session
			const unboundEvent: GhosttySurfaceUnboundEvent = {
				type: 'ghostty_surface_unbound',
				ghosttySurfaceId,
			};
			this.deps.emitRexEvent(existingProcess.projectId, unboundEvent, undefined, previousSessionId);

			log.info('harness_process_manager.ghostty_surface_reassigned', {
				message: 'Ghostty surface reassigned from another session',
				data: {
					ghosttySurfaceId,
					previousSessionId,
					newSessionId: targetSessionId,
				},
			});

			return previousSessionId;
		}

		// Also check sessions directly (surface might be bound to session without a process)
		const sessions = this.deps.sessionRepo.listSessions();
		for (const session of sessions) {
			if (
				session.sessionId !== targetSessionId &&
				session.active?.ghosttySurfaceId === ghosttySurfaceId
			) {
				// Unbind from this session
				this.deps.sessionRepo.updateActiveGhosttySurface(session.sessionId, null);

				// Emit unbound event
				const unboundEvent: GhosttySurfaceUnboundEvent = {
					type: 'ghostty_surface_unbound',
					ghosttySurfaceId,
				};
				this.deps.emitRexEvent(session.projectId, unboundEvent, undefined, session.sessionId);

				log.info('harness_process_manager.ghostty_surface_reassigned', {
					message: 'Ghostty surface reassigned from another session',
					data: {
						ghosttySurfaceId,
						previousSessionId: session.sessionId,
						newSessionId: targetSessionId,
					},
				});

				return session.sessionId;
			}
		}

		return undefined;
	}
}
