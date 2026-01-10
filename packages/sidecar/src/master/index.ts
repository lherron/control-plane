// New Agent SDK-based MasterSession (Rex's throne)
export { MasterSessionSDK as MasterSession } from './master-session-sdk.js';
export type { MasterSessionConfig, MasterSessionState } from './master-session-sdk.js';

// Legacy exports kept for compatibility
export { MASTER_SYSTEM_PROMPT } from './system-prompt.js';
export { createDecisionTool, parseDecision } from './tools/decision.js';
export type { DecisionCallback } from './tools/decision.js';
export type { ProjectInfo } from './tools/project-info.js';
export type { CancelResult } from './tools/control.js';
export type { PreferenceValue, StoredPreference } from './tools/preferences.js';
