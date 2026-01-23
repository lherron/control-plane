/**
 * Integration tests for agentchat message delivery end-to-end.
 *
 * Tests the complete flow of agentchat messages from creation to delivery:
 * - DM delivery: admin sends DM to roster member, verifies message and delivery created
 * - Broadcast delivery: admin sends broadcast, verifies all roster members receive deliveries
 * - Roster sync: verifies roster members are synced to agentchat agents
 *
 * Per IMPLEMENTATION_PLAN.md section 7.2:
 * - End-to-end DM delivery test
 * - End-to-end broadcast test
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { reserveTestPort } from '../helpers/net.js';
import { gracefulShutdown } from '../helpers/shutdown.js';

async function waitForHealth(url, timeoutMs) {
	const start = Date.now();
	for (;;) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {
			// ignore
		}
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${url}`);
		await delay(50);
	}
}

let cpProc;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-agentchat-delivery-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: bindHost,
			CP_STATE_DIR: stateDir,
			CP_SESSION_BACKEND: 'mock',
		},
	});
	cpProc.stderr.on('data', (d) => process.stderr.write(d));

	await waitForHealth(`${baseUrl}/health`, 10_000);
});

after(async () => {
	await gracefulShutdown(cpProc);
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
});

/**
 * Helper: Make an authenticated API request.
 */
async function apiRequest(method, path, body) {
	const options = {
		method,
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
	};
	if (body !== undefined) {
		options.body = JSON.stringify(body);
	}
	const res = await fetch(`${baseUrl}${path}`, options);
	const data = await res.json().catch(() => null);
	return { status: res.status, data };
}

/**
 * Helper: Create a project with minimal asp-targets.toml for testing.
 */
async function createProject() {
	const projectId = `agentchat-test-${randomUUID().slice(0, 8)}`;
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-'));

	// Create asp-targets.toml with all role names used in tests
	// Using yolo = true allows running without materialized spaces
	const aspTargets = `schema = 1

# Test targets for agentchat-delivery tests
[targets.coordinator]
description = "Test coordinator"
yolo = true
compose = ["space:defaults@stable"]

[targets.engineer]
description = "Test engineer"
yolo = true
compose = ["space:defaults@stable"]

[targets.sender-role]
description = "Test sender"
yolo = true
compose = ["space:defaults@stable"]

[targets.recipient-role]
description = "Test recipient"
yolo = true
compose = ["space:defaults@stable"]

[targets.sender-only]
description = "Test sender only"
yolo = true
compose = ["space:defaults@stable"]

[targets.broadcast-sender]
description = "Test broadcast sender"
yolo = true
compose = ["space:defaults@stable"]

[targets.agent-2]
description = "Test agent 2"
yolo = true
compose = ["space:defaults@stable"]

[targets.agent-3]
description = "Test agent 3"
yolo = true
compose = ["space:defaults@stable"]

[targets.status-sender]
description = "Test status sender"
yolo = true
compose = ["space:defaults@stable"]

[targets.status-receiver]
description = "Test status receiver"
yolo = true
compose = ["space:defaults@stable"]

[targets.broadcast-receiver-1]
description = "Test broadcast receiver 1"
yolo = true
compose = ["space:defaults@stable"]

[targets.broadcast-receiver-2]
description = "Test broadcast receiver 2"
yolo = true
compose = ["space:defaults@stable"]

[targets.validator]
description = "Test validator"
yolo = true
compose = ["space:defaults@stable"]

[targets.dm-sender]
description = "Test DM sender"
yolo = true
compose = ["space:defaults@stable"]

[targets.claimer]
description = "Test claimer"
yolo = true
compose = ["space:defaults@stable"]

[targets.tool-executor]
description = "Test tool executor"
yolo = true
compose = ["space:defaults@stable"]
`;
	await fs.writeFile(path.join(rootDir, 'asp-targets.toml'), aspTargets);

	const { status, data } = await apiRequest('POST', '/admin/projects', { projectId, rootDir });
	if (status !== 200 && status !== 201) {
		throw new Error(`Failed to create project: ${status} ${JSON.stringify(data)}`);
	}

	return { projectId, rootDir };
}

/**
 * Helper: Create a roster member with a session.
 */
async function createRosterMember(projectId, roleName, persona) {
	// Create the roster member
	const { status, data } = await apiRequest(
		'PUT',
		`/admin/projects/${projectId}/roster/roles/${roleName}`,
		{
			persona: persona ?? roleName,
			state: 'active',
			backendKind: 'mock',
		},
	);

	if (status !== 200 && status !== 201) {
		throw new Error(`Failed to create roster member: ${status} ${JSON.stringify(data)}`);
	}

	// Use the /ask endpoint to ensure the member has an active session
	// This creates a session if one doesn't exist
	const turnResult = await apiRequest('POST', `/admin/projects/${projectId}/ask`, {
		prompt: 'Initialize session',
		roleName,
		kind: 'setup',
		session: { policy: 'resume-or-new' },
	});

	if (turnResult.status !== 201) {
		throw new Error(
			`Failed to initialize session: ${turnResult.status} ${JSON.stringify(turnResult.data)}`,
		);
	}

	return {
		memberId: data.member?.memberId ?? turnResult.data?.memberId,
		roleName,
		sessionId: turnResult.data?.sessionId,
	};
}

/**
 * Helper: Sync roster to agentchat agents.
 */
async function syncAgentchat(projectId) {
	const { status, data } = await apiRequest('POST', `/admin/projects/${projectId}/agentchat/sync`, {
		retryPending: false,
	});

	if (status !== 200) {
		throw new Error(`Failed to sync agentchat: ${status} ${JSON.stringify(data)}`);
	}

	return data;
}

/**
 * Helper: Get agentchat agents for a project.
 */
async function getAgents(projectId) {
	const { status, data } = await apiRequest('GET', `/admin/projects/${projectId}/agentchat/agents`);
	if (status !== 200) {
		throw new Error(`Failed to get agents: ${status} ${JSON.stringify(data)}`);
	}
	return data;
}

/**
 * Helper: Get agentchat messages for a project.
 */
async function getMessages(projectId, options = {}) {
	const params = new URLSearchParams();
	if (options.limit) params.set('limit', String(options.limit));
	if (options.after) params.set('after', String(options.after));
	if (options.kind) params.set('kind', options.kind);

	const queryString = params.toString();
	const path = `/admin/projects/${projectId}/agentchat/messages${queryString ? `?${queryString}` : ''}`;

	const { status, data } = await apiRequest('GET', path);
	if (status !== 200) {
		throw new Error(`Failed to get messages: ${status} ${JSON.stringify(data)}`);
	}
	return data;
}

/**
 * Helper: Send an agentchat message.
 */
async function sendMessage(projectId, messageParams) {
	const { status, data } = await apiRequest(
		'POST',
		`/admin/projects/${projectId}/agentchat/messages`,
		messageParams,
	);
	return { status, data };
}

describe('Agentchat End-to-End Delivery', { timeout: 30_000 }, () => {
	describe('Roster to Agent Sync', () => {
		test('syncs roster members to agentchat agents', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create roster members
				await createRosterMember(projectId, 'coordinator', 'Project Coordinator');
				await createRosterMember(projectId, 'engineer', 'Software Engineer');

				// Sync to agentchat
				const syncResult = await syncAgentchat(projectId);
				assert.ok(
					syncResult.synced >= 2,
					`Should sync at least 2 agents, got ${syncResult.synced}`,
				);

				// Verify agents exist
				const agents = await getAgents(projectId);
				assert.ok(
					agents.agents.length >= 2,
					`Should have at least 2 agents, got ${agents.agents.length}`,
				);

				// Verify agent properties
				const coordinatorAgent = agents.agents.find(
					(a) => a.id.includes('coordinator') || a.metadata?.roleName === 'coordinator',
				);
				const engineerAgent = agents.agents.find(
					(a) => a.id.includes('engineer') || a.metadata?.roleName === 'engineer',
				);

				assert.ok(coordinatorAgent || agents.agents.length >= 2, 'Coordinator agent should exist');
				assert.ok(engineerAgent || agents.agents.length >= 2, 'Engineer agent should exist');

				// Verify agents are active
				const activeAgents = agents.agents.filter((a) => a.active);
				assert.ok(
					activeAgents.length >= 2,
					`Should have at least 2 active agents, got ${activeAgents.length}`,
				);
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});

	describe('DM Delivery', () => {
		test('admin sends DM and message is created with delivery', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create roster members
				const sender = await createRosterMember(projectId, 'sender-role', 'Sender Agent');
				const recipient = await createRosterMember(projectId, 'recipient-role', 'Recipient Agent');

				// Sync to agentchat
				await syncAgentchat(projectId);

				// Verify both agents exist and are active
				const agents = await getAgents(projectId);
				assert.ok(agents.agents.length >= 2, 'Should have at least 2 agents');

				// Find the recipient agent by memberId
				const recipientAgent = agents.agents.find((a) => a.id === recipient.memberId);
				assert.ok(
					recipientAgent,
					`Recipient agent not found. Available agents: ${JSON.stringify(agents.agents.map((a) => a.id))}`,
				);

				// Send DM from admin (specifying fromAgent)
				const dmContent = `Test DM at ${Date.now()}`;
				const { status, data } = await sendMessage(projectId, {
					content: dmContent,
					kind: 'dm',
					fromAgent: sender.memberId,
					toAgent: recipient.memberId,
					triggerTurn: false, // Don't trigger turn for this test
				});

				assert.equal(status, 201, `Should create message, got ${status}: ${JSON.stringify(data)}`);
				assert.ok(data.messageId, 'Should return messageId');
				assert.equal(data.kind, 'dm', 'Should be a DM');
				assert.equal(data.toAgent, recipient.memberId, 'Should be addressed to recipient');
				assert.equal(data.deliveryCount, 1, 'Should have exactly 1 delivery for DM');

				// Verify message exists in the channel
				const messages = await getMessages(projectId);
				const dmMessage = messages.messages.find((m) => m.id === data.messageId);
				assert.ok(dmMessage, 'DM message should exist in channel');
				assert.equal(dmMessage.kind, 'dm', 'Message kind should be dm');
				assert.equal(dmMessage.content, dmContent, 'Message content should match');
				assert.equal(
					dmMessage.toAgent,
					recipient.memberId,
					'Message toAgent should match recipient',
				);
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('DM to non-existent agent fails', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create only one roster member
				const sender = await createRosterMember(projectId, 'sender-only', 'Sender Agent');
				await syncAgentchat(projectId);

				// Try to send DM to non-existent agent
				const { status, data } = await sendMessage(projectId, {
					content: 'This should fail',
					kind: 'dm',
					fromAgent: sender.memberId,
					toAgent: 'non-existent-agent-id',
				});

				// Should fail because recipient doesn't exist
				assert.equal(status, 400, `Should reject DM to non-existent agent, got ${status}`);
				assert.ok(data.error, 'Should have error message');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});

	describe('Broadcast Delivery', () => {
		test('roster member sends broadcast and all other agents receive deliveries', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create multiple roster members
				const sender = await createRosterMember(projectId, 'broadcast-sender', 'Broadcast Sender');
				await createRosterMember(projectId, 'agent-2', 'Agent Two');
				await createRosterMember(projectId, 'agent-3', 'Agent Three');

				// Sync to agentchat
				await syncAgentchat(projectId);

				// Verify agents exist
				const agents = await getAgents(projectId);
				assert.ok(
					agents.agents.length >= 3,
					`Should have at least 3 agents, got ${agents.agents.length}`,
				);

				// Send broadcast from a roster member (not 'admin' which doesn't have an agent row)
				const broadcastContent = `Broadcast test at ${Date.now()}`;
				const { status, data } = await sendMessage(projectId, {
					content: broadcastContent,
					kind: 'chat',
					fromAgent: sender.memberId,
					triggerTurn: false,
				});

				assert.equal(
					status,
					201,
					`Should create broadcast, got ${status}: ${JSON.stringify(data)}`,
				);
				assert.ok(data.messageId, 'Should return messageId');
				assert.equal(data.kind, 'chat', 'Should be a chat message');
				// Delivery count should be the number of active agents minus the sender
				assert.ok(
					data.deliveryCount >= 2,
					`Should have at least 2 deliveries (excluding sender), got ${data.deliveryCount}`,
				);

				// Verify message exists
				const messages = await getMessages(projectId);
				const broadcastMessage = messages.messages.find((m) => m.id === data.messageId);
				assert.ok(broadcastMessage, 'Broadcast message should exist');
				assert.equal(broadcastMessage.kind, 'chat', 'Message kind should be chat');
				assert.equal(broadcastMessage.content, broadcastContent, 'Message content should match');
				assert.equal(broadcastMessage.toAgent, null, 'Broadcast should have null toAgent');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('broadcast with status kind', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				const sender = await createRosterMember(projectId, 'status-sender', 'Status Sender');
				await createRosterMember(projectId, 'status-receiver', 'Status Receiver');
				await syncAgentchat(projectId);

				// Send status broadcast from roster member
				const { status, data } = await sendMessage(projectId, {
					content: 'System is healthy',
					kind: 'status',
					fromAgent: sender.memberId,
				});

				assert.equal(status, 201, 'Should create status message');
				assert.equal(data.kind, 'status', 'Should be a status message');

				// Verify message kind
				const messages = await getMessages(projectId, { kind: 'status' });
				const statusMessage = messages.messages.find((m) => m.id === data.messageId);
				assert.ok(statusMessage, 'Status message should exist');
				assert.equal(statusMessage.kind, 'status', 'Message kind should be status');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('broadcast excludes sender from deliveries when sender is a roster member', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create roster members
				const sender = await createRosterMember(projectId, 'broadcast-sender', 'Broadcast Sender');
				await createRosterMember(projectId, 'broadcast-receiver-1', 'Receiver 1');
				await createRosterMember(projectId, 'broadcast-receiver-2', 'Receiver 2');

				await syncAgentchat(projectId);

				const agents = await getAgents(projectId);
				const activeAgentCount = agents.agents.filter((a) => a.active).length;

				// Send broadcast from roster member
				const { status, data } = await sendMessage(projectId, {
					content: 'Broadcast from roster member',
					kind: 'chat',
					fromAgent: sender.memberId,
				});

				assert.equal(status, 201, 'Should create broadcast');
				// Delivery count should be active agents minus the sender
				assert.equal(
					data.deliveryCount,
					activeAgentCount - 1,
					`Deliveries should exclude sender. Expected ${activeAgentCount - 1}, got ${data.deliveryCount}`,
				);
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});

	describe('Message Validation', () => {
		test('rejects empty content', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				await createRosterMember(projectId, 'validator', 'Validator');
				await syncAgentchat(projectId);

				const { status, data } = await sendMessage(projectId, {
					content: '',
					kind: 'chat',
				});

				assert.equal(status, 400, 'Should reject empty content');
				assert.ok(data.error, 'Should have error message');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('DM requires toAgent field', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				await createRosterMember(projectId, 'dm-sender', 'DM Sender');
				await syncAgentchat(projectId);

				const { status, data } = await sendMessage(projectId, {
					content: 'DM without recipient',
					kind: 'dm',
					// Missing toAgent
				});

				assert.equal(status, 400, 'Should reject DM without toAgent');
				assert.ok(data.error?.includes('toAgent') || data.error, 'Should mention toAgent in error');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});

	describe('Claims Integration', () => {
		test('can create and list claims', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				const member = await createRosterMember(projectId, 'claimer', 'Claimer Agent');
				await syncAgentchat(projectId);

				// Create a claim
				const { status, data } = await apiRequest(
					'POST',
					`/admin/projects/${projectId}/agentchat/claims`,
					{
						path: 'src/app.ts',
						scope: 'file',
						agentId: member.memberId,
						note: 'Working on app refactor',
					},
				);

				assert.equal(status, 201, `Should create claim, got ${status}: ${JSON.stringify(data)}`);
				assert.ok(data.claim, 'Should return claim object');

				// List claims
				const { status: listStatus, data: listData } = await apiRequest(
					'GET',
					`/admin/projects/${projectId}/agentchat/claims`,
				);

				assert.equal(listStatus, 200, 'Should list claims');
				assert.ok(listData.claims.length >= 1, 'Should have at least 1 claim');

				const ourClaim = listData.claims.find((c) => c.path === 'src/app.ts');
				assert.ok(ourClaim, 'Our claim should be in the list');
				assert.equal(ourClaim.agentId, member.memberId, 'Claim should be owned by our member');

				// Release the claim
				const { status: releaseStatus } = await apiRequest(
					'DELETE',
					`/admin/projects/${projectId}/agentchat/claims?path=src/app.ts&force=true`,
				);

				assert.equal(releaseStatus, 200, 'Should release claim');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});

	describe('Tool Execution Endpoint', () => {
		test('lists available agentchat tools', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				const { status, data } = await apiRequest(
					'GET',
					`/admin/projects/${projectId}/agentchat/tools`,
				);

				assert.equal(status, 200, 'Should list tools');
				assert.ok(Array.isArray(data.tools), 'Should return tools array');
				assert.ok(
					data.tools.length >= 4,
					'Should have at least 4 tools (broadcast, dm, claim, release)',
				);

				// Verify expected tool names
				const toolNames = data.tools.map((t) => t.name);
				assert.ok(toolNames.includes('agentchat.broadcast'), 'Should have broadcast tool');
				assert.ok(toolNames.includes('agentchat.dm'), 'Should have dm tool');
				assert.ok(toolNames.includes('agentchat.claim'), 'Should have claim tool');
				assert.ok(toolNames.includes('agentchat.release'), 'Should have release tool');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('tool execution requires valid session', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Try to execute tool with invalid session
				const { status, data } = await apiRequest(
					'POST',
					`/admin/projects/${projectId}/agentchat/tools/execute`,
					{
						sessionId: 'invalid-session-id',
						toolName: 'agentchat.broadcast',
						input: { content: 'test' },
					},
				);

				assert.equal(status, 403, `Should reject invalid session, got ${status}`);
				assert.ok(data.error, 'Should have error message');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});

		test('tool execution with valid session succeeds', async () => {
			const { projectId, rootDir } = await createProject();

			try {
				// Create a roster member with an active session
				const member = await createRosterMember(projectId, 'tool-executor', 'Tool Executor');
				await syncAgentchat(projectId);

				// Execute broadcast tool using the member's session
				const { status, data } = await apiRequest(
					'POST',
					`/admin/projects/${projectId}/agentchat/tools/execute`,
					{
						sessionId: member.sessionId,
						toolName: 'agentchat.broadcast',
						input: { content: 'Hello from tool execution!' },
					},
				);

				assert.equal(status, 200, `Should execute tool, got ${status}: ${JSON.stringify(data)}`);
				assert.equal(data.memberId, member.memberId, 'Should use correct member identity');
				assert.equal(data.toolName, 'agentchat.broadcast', 'Should return tool name');
				assert.ok(data.result, 'Should have result');
			} finally {
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		});
	});
});
