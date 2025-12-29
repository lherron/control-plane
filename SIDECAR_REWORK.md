# Sidecar Rework: Preprocessing Router Architecture

## The Master Blaster Model

From Mad Max: Beyond Thunderdome - "Master Blaster runs Bartertown."

```
        ┌─────────────┐
        │   MASTER    │  ← Small, smart, makes decisions
        │  (Sidecar)  │     "Who runs Bartertown?"
        └──────┬──────┘
               │ rides on
        ┌──────▼──────┐
        │   BLASTER   │  ← Big, powerful, does heavy work
        │   (Agent)   │     Computational muscle
        └─────────────┘
```

**Master (Sidecar):**
- Small, intelligent, strategic
- Decides what needs doing
- Handles negotiations, simple questions directly
- Knows when to unleash Blaster

**Blaster (Pi-Session Agent):**
- Massive computational power
- Does the heavy lifting (code, tools, complex reasoning)
- Follows Master's direction
- Expensive to engage

The key insight: **you don't send Blaster to answer "what time is it?"**

The sidecar is the brains that knows when raw power is needed vs. when a quick answer suffices.

---

## Current vs Proposed Architecture

### Current Flow

```
Discord Message → Gateway → CP → Run Queue → Pi-Session → Response
                                      ↑
Sidecar (OOB) ─────────────────────────┘ (parallel, for restart/status/etc)
```

### Proposed Flow

```
Discord Message → Gateway → CP → SIDECAR TRIAGE ─┬→ Sidecar Response (different persona)
                                                 └→ Run Queue → Pi-Session → Agent Response
```

The sidecar becomes a **routing/preprocessing layer** that intercepts every message.

---

## Current Message Flow (Reference)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              DISCORD GATEWAY                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│  Events.MessageCreate                                                        │
│       ↓                                                                      │
│  bindings.getProjectIdFor(convo)  →  lookup space/session                   │
│       ↓                                                                      │
│  Send placeholder: "⏳ Processing..."                                        │
│       ↓                                                                      │
│  sessionEventsManager.sendInput()                                           │
│       ↓                                                                      │
│  ws.send('gateway.session.input', {projectId, content, conversation})       │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │ WebSocket
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                             CONTROL PLANE                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│  GatewayServer.onMessage('gateway.session.input')                           │
│       ↓                                                                      │
│  sessionRepo.resolveSession()  →  find/create SessionRecord                 │
│       ↓                                                                      │
│  Convert to NormalizedInput                                                  │
│       ↓                                                                      │
│  runs.enqueue(input)  →  emit('run_queued')                                 │
│       ↓                                                                      │
│  runs.startRun()                                                             │
│       ├── status: 'injecting'                                                │
│       ├── session.ensureStarted(space, sessionRecord)                        │
│       ├── status: 'running'                                                  │
│       └── session.sendUserPrompt(projectId, prompt, {runId})                │
└─────────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                           PI-SESSION BACKEND                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│  PiSession.start()                                                           │
│       ├── Build skills, hooks, tools                                         │
│       ├── createAgentSession({...})  →  pi-coding-agent SDK                 │
│       └── subscribeToEvents()                                                │
│                                                                              │
│  agentSession.sendUserInput(prompt, attachments)                            │
│       ↓                                                                      │
│  [PI-CODING-AGENT LLM LOOP]                                                  │
│       ↓                                                                      │
│  AgentSessionEvent stream → mapPiEventToRexEvent() → emitRexEvent()         │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         CONTROL PLANE - EVENT HUB                            │
├─────────────────────────────────────────────────────────────────────────────┤
│  EventHub.emit(projectId, event, runId, sessionId)                          │
│       ↓                                                                      │
│  Build envelope: 'cp.session.event'                                         │
│       ↓                                                                      │
│  sendToGateway(gatewayId, envelope)                                         │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │ WebSocket
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         DISCORD GATEWAY - RENDER                             │
├─────────────────────────────────────────────────────────────────────────────┤
│  SessionEventsManager.handleEvent()                                          │
│       ↓                                                                      │
│  processEvent(state, event)  →  update RunState                             │
│       ↓                                                                      │
│  runStateToFrame(run)  →  RenderFrame                                       │
│       ↓                                                                      │
│  Discord API: message.edit({ content, components, files })                  │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Proposed Flow with Sidecar Triage

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              DISCORD GATEWAY                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│  MessageCreate                                                               │
│       ↓                                                                      │
│  ws.send('gateway.session.input', {projectId, content, conversation})       │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                             CONTROL PLANE                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  onSessionInput()                                                            │
│       ↓                                                                      │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │                    SIDECAR TRIAGE (NEW)                                │  │
│  │                                                                         │  │
│  │  Input: NormalizedInput + transcript context                           │  │
│  │                                                                         │  │
│  │  1. Pattern match: /status, /help, /restart → sidecar                  │  │
│  │  2. Simple query detection → sidecar                                    │  │
│  │  3. Complexity heuristics (tool keywords, code refs) → agent           │  │
│  │  4. LLM classifier (haiku) for ambiguous → sidecar|agent               │  │
│  │                                                                         │  │
│  │  Output: TriageResult { handler, reason, confidence }                  │  │
│  └───────────────────────────────────────────────────────────────────────┘  │
│       │                                                                      │
│       │                                                                      │
│       ├─────── handler === 'sidecar' ──────────────────────────────┐        │
│       │                                                             │        │
│       │        ┌────────────────────────────────────────────────────▼───┐   │
│       │        │              SIDECAR RESPONDER                          │   │
│       │        │                                                          │   │
│       │        │  • Has read access to transcript (context)              │   │
│       │        │  • Uses fast LLM (haiku) or templates                   │   │
│       │        │  • Generates response with sidecar persona              │   │
│       │        │                                                          │   │
│       │        │  Output: SidecarResponse {                               │   │
│       │        │    content: "...",                                       │   │
│       │        │    persona: { id: 'sidecar', displayName: 'Rex Asst' }  │   │
│       │        │  }                                                       │   │
│       │        └────────────────────────────────────────────────────┬───┘   │
│       │                                                             │        │
│       │                                                             ▼        │
│       │        ┌────────────────────────────────────────────────────────┐   │
│       │        │  Emit: 'cp.sidecar.response'                           │   │
│       │        │  (does NOT create a run, no run queue involved)        │   │
│       │        └──────────────────────────┬─────────────────────────────┘   │
│       │                                   │                                  │
│       │                                   │                                  │
│       └─────── handler === 'agent' ───────┼──────────────────────┐          │
│                                           │                       │          │
│                                           │                       ▼          │
│                                           │        ┌─────────────────────┐  │
│                                           │        │  runs.enqueue()     │  │
│                                           │        │  (existing flow)    │  │
│                                           │        └──────────┬──────────┘  │
│                                           │                   │              │
│                                           │                   ▼              │
│                                           │        ┌─────────────────────┐  │
│                                           │        │  Pi-Session Backend │  │
│                                           │        │  (full agent run)   │  │
│                                           │        └──────────┬──────────┘  │
│                                           │                   │              │
│                                           │                   ▼              │
│                                           │        ┌─────────────────────┐  │
│                                           │        │  EventHub.emit()    │  │
│                                           │        │  'cp.session.event' │  │
│                                           │        │  persona: 'agent'   │  │
│                                           │        └──────────┬──────────┘  │
│                                           │                   │              │
└───────────────────────────────────────────┼───────────────────┼──────────────┘
                                            │                   │
                 ┌──────────────────────────┘                   │
                 │                                              │
                 ▼                                              ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    DISCORD GATEWAY - DUAL BOT RENDER                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌─────────────────────────┐          ┌─────────────────────────┐          │
│  │     MASTER CLIENT       │          │     BLASTER CLIENT      │          │
│  │     (Sidecar Bot)       │          │     (Agent Bot)         │          │
│  │                         │          │                         │          │
│  │  Token: DISCORD_MASTER  │          │  Token: DISCORD_BLASTER │          │
│  │  Listens for messages   │          │  Idle (render only)     │          │
│  │  Handles own buttons    │          │  Handles own buttons    │          │
│  └────────────┬────────────┘          └────────────┬────────────┘          │
│               │                                    │                        │
│               │    ┌────────────────────────┐      │                        │
│               └───►│     EVENT ROUTER       │◄─────┘                        │
│                    │                        │                               │
│                    │  'cp.sidecar.response' │──► Master sends               │
│                    │  'cp.session.event'    │──► Blaster sends              │
│                    └────────────────────────┘                               │
│                                                                              │
│  Button interactions route to owning bot:                                   │
│    • master:projectId:actionId      → Master client                         │
│    • blaster:projectId:runId:actionId → Blaster client                      │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌─────────────────────┐
                    │  Discord Channel    │
                    │                     │
                    │  [Blaster] code...  │  ← Agent bot user
                    │  [Master] hi!       │  ← Sidecar bot user
                    │  [Blaster] done!    │  ← Agent bot user
                    │                     │
                    └─────────────────────┘
```

---

## Data Model Changes

### packages/shared - New Types

```typescript
// Persona identity for rendering
interface Persona {
  id: string;              // 'master' | 'blaster' | custom
  displayName: string;     // "Master" vs "Blaster"
  avatarUrl?: string;
}

// Triage decision
interface TriageResult {
  handler: 'sidecar' | 'agent';
  reason?: string;         // "matched /status command"
  confidence?: number;     // if LLM-based
}

// Sidecar's direct response (bypasses run queue)
interface SidecarResponse {
  projectId: ProjectId;
  conversationId: string;
  ui: UiHandle;
  content: string;
  persona: Persona;
}

// Extend RenderFrame to include persona
interface RenderFrame {
  // ...existing fields
  persona?: Persona;       // NEW: who is speaking
}
```

### packages/protocol - New Event Type

```typescript
// New envelope type for sidecar responses
export const CpSidecarResponseSchema = z.object({
  projectId: ProjectIdSchema,
  ui: UiHandleSchema,
  content: z.string(),
  persona: PersonaSchema,
  inReplyTo: z.string().optional(),  // original message ID
});

// Envelope type: 'cp.sidecar.response'
```

---

## Package-by-Package Changes

### packages/sidecar - Add Triage + Responder

```typescript
// New interfaces
interface SidecarTriageService {
  triage(
    input: NormalizedInput,
    context: TriageContext
  ): Promise<TriageResult>;
}

interface TriageContext {
  recentTranscript?: string;      // last N messages for context
  sessionMeta?: SessionMetadata;  // token usage, run count, etc.
  spaceConfig?: SpaceConfig;      // sidecar rules/patterns
}

interface SidecarResponder {
  respond(
    input: NormalizedInput,
    triageResult: TriageResult,
    context: TriageContext
  ): Promise<SidecarResponse>;
}
```

**Triage implementation (hybrid approach):**

```typescript
class HybridTriageService implements SidecarTriageService {
  async triage(input: NormalizedInput, ctx: TriageContext): Promise<TriageResult> {
    // 1. Rule-based fast path (no LLM needed)
    if (this.matchesCommand(input.content)) {
      return { handler: 'sidecar', reason: 'command_match' };
    }

    // 2. Simple heuristics
    if (this.isSimpleQuestion(input.content)) {
      return { handler: 'sidecar', reason: 'simple_question' };
    }

    // 3. LLM classification for ambiguous cases (fast model)
    if (this.needsClassification(input.content)) {
      return await this.llmClassify(input, ctx);
    }

    // 4. Default to agent for complex/tool-requiring tasks
    return { handler: 'agent', reason: 'default' };
  }

  private matchesCommand(content: string): boolean {
    return /^\/(status|help|restart|info|summarize)/.test(content);
  }

  private isSimpleQuestion(content: string): boolean {
    const patterns = [
      /^what('s| is) (the )?(time|date)/i,
      /^(hi|hello|hey)[\s!.]*$/i,
      /^how are you/i,
      /^what are you (doing|working on)/i,
    ];
    return patterns.some(p => p.test(content));
  }
}
```

### packages/control-plane - Insert Triage Step

```typescript
// New InputRouter class
class InputRouter {
  constructor(
    private sidecar: SidecarTriageService,
    private responder: SidecarResponder,
    private runs: RunManager,
    private sendToGateway: SendToGatewayFn,
  ) {}

  async routeInput(gatewayId: string, input: NormalizedInput): Promise<void> {
    // Build triage context
    const context = await this.buildTriageContext(input.projectId);

    // Triage decision
    const result = await this.sidecar.triage(input, context);

    if (result.handler === 'sidecar') {
      // Sidecar handles directly - no run created
      const response = await this.responder.respond(input, result, context);

      this.sendToGateway(gatewayId, {
        type: 'cp.sidecar.response',
        payload: response,
      });

      // Optionally log to transcript as system/sidecar message
      await this.logSidecarInteraction(input, response);
      return;
    }

    // Normal agent flow
    await this.runs.enqueue(input);
  }
}

// Wire into existing handler
gatewayHandlers.onSessionInput = async (gatewayId, input) => {
  const normalized = toNormalizedInput(input);
  await inputRouter.routeInput(gatewayId, normalized);
};
```

### packages/gateway-discord - Dual Bot Architecture

**Why two bots instead of webhooks?**

Webhooks can display custom usernames/avatars, but they **cannot receive button interactions**.
Since both Master (sidecar) and Blaster (agent) need to present action buttons to users,
we need two full bot accounts that can each handle their own interactions.

```typescript
// Environment variables
// DISCORD_MASTER_TOKEN  - Sidecar bot token
// DISCORD_BLASTER_TOKEN - Agent bot token

interface DualBotConfig {
  master: { token: string };
  blaster: { token: string };
}

class DualBotGateway {
  private master: Client;
  private blaster: Client;

  constructor(config: DualBotConfig) {
    // Master: receives messages, handles sidecar responses + its buttons
    this.master = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    // Blaster: renders agent responses + handles its buttons
    this.blaster = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        // No MessageContent needed - doesn't read messages
      ],
    });
  }

  async start() {
    await Promise.all([
      this.master.login(config.master.token),
      this.blaster.login(config.blaster.token),
    ]);

    // Master receives all user messages
    this.master.on(Events.MessageCreate, (msg) => this.handleMessage(msg));

    // Each bot handles its own button interactions
    this.master.on(Events.InteractionCreate, (i) => this.handleMasterInteraction(i));
    this.blaster.on(Events.InteractionCreate, (i) => this.handleBlasterInteraction(i));
  }

  // Route CP events to correct bot for rendering
  async render(event: CpEvent) {
    if (event.type === 'cp.sidecar.response') {
      return this.renderWithMaster(event.payload);
    } else {
      return this.renderWithBlaster(event.payload);
    }
  }

  private async renderWithMaster(response: SidecarResponse) {
    const channel = await this.master.channels.fetch(response.ui.channelId);
    if (!channel?.isTextBased()) return;

    // Master can send/edit messages with buttons
    await channel.send({
      content: response.content,
      components: response.actions ? [buildActionRow(response.actions, 'master')] : [],
    });
  }

  private async renderWithBlaster(frame: RenderFrame) {
    const channel = await this.blaster.channels.fetch(frame.ui.channelId);
    if (!channel?.isTextBased()) return;

    // Existing agent render logic, but uses blaster client
    // ... message.edit({ content, components, files })
  }
}
```

**Button CustomId Format:**

```typescript
// Master's buttons
`master:${projectId}:${actionId}`

// Blaster's buttons
`blaster:${projectId}:${runId}:${actionId}`
```

**Interaction Handlers:**

```typescript
private handleMasterInteraction(interaction: Interaction) {
  if (!interaction.isButton()) return;

  const [prefix, projectId, actionId] = interaction.customId.split(':');
  if (prefix !== 'master') return;

  // Forward to CP
  this.ws.send('gateway.session.action', {
    projectId,
    actionId,
    source: 'sidecar',
  });

  await interaction.deferUpdate();
}

private handleBlasterInteraction(interaction: Interaction) {
  if (!interaction.isButton()) return;

  const [prefix, projectId, runId, actionId] = interaction.customId.split(':');
  if (prefix !== 'blaster') return;

  // Forward to CP (existing flow)
  this.ws.send('gateway.session.action', {
    projectId,
    runId,
    actionId,
    source: 'agent',
  });

  await interaction.deferUpdate();
}
```

**Discord Developer Portal Setup:**

1. Create **two** applications (e.g., "Rex Master", "Rex Blaster")
2. Create bot for each application
3. Copy tokens to environment variables
4. Generate invite URLs with required permissions for both
5. Invite both bots to the same servers

**Required Bot Permissions (both bots):**

```
- Send Messages
- Embed Links
- Attach Files
- Read Message History
- Use External Emojis
- Add Reactions
```

Master additionally needs:
```
- Read Messages/View Channels (to receive user input)
```

---

## Configuration

### Environment Variables

```bash
# Discord Gateway - Dual Bot Tokens
DISCORD_MASTER_TOKEN=...     # Sidecar bot (receives messages, handles simple queries)
DISCORD_BLASTER_TOKEN=...    # Agent bot (renders agent responses)

# Existing variables unchanged
REX_TOKEN=dev
REX_CP_WS_URL=ws://127.0.0.1:7420/ws
REX_GATEWAY_ID=discord-main
```

### Space Configuration

```typescript
interface SpaceConfig {
  // ...existing

  personas: {
    agent: Persona;      // Blaster's identity
    sidecar: Persona;    // Master's identity
  };

  sidecar: {
    enabled: boolean;
    mode: 'rules' | 'llm' | 'hybrid';
    triageModel?: string;              // 'haiku' for fast classification
    alwaysHandlePatterns?: string[];   // regex: ['^/status', '^/help']
    neverHandlePatterns?: string[];    // regex: ['^fix ', '^implement ']
  };
}
```

---

## Summary of Changes

| Package | What Changes |
|---------|--------------|
| **shared** | Add `Persona`, `TriageResult`, `SidecarResponse`; extend `RenderFrame` with persona |
| **protocol** | Add `CpSidecarResponseSchema` envelope type |
| **sidecar** | Add `SidecarTriageService` + `SidecarResponder` interfaces; implement hybrid triage |
| **control-plane** | Insert `InputRouter` before run queue; emit `cp.sidecar.response` for sidecar-handled |
| **gateway-discord** | Dual bot architecture (`DualBotGateway`); Master receives messages + renders sidecar; Blaster renders agent; each handles own button interactions |
| **cli** | Add persona configuration commands (optional) |
| **environment** | Add `DISCORD_MASTER_TOKEN`, rename existing to `DISCORD_BLASTER_TOKEN` |
| **Discord Portal** | Create second bot application for Master |

---

## Key Design Decisions

### Why Sidecar Doesn't Create Runs

The sidecar short-circuits the flow entirely. This keeps the run queue clean for actual agent work, while sidecar responses are lightweight fire-and-forget messages with a different visual identity.

### Discord Persona Options (Decision Record)

| Method | How it works | Tradeoffs |
|--------|--------------|-----------|
| **Webhooks** | `webhook.send({ username, avatarURL, content })` | Best UX, but **cannot receive button interactions** |
| **Dual bots** ✓ | Separate bot token for Master and Blaster | Both can have buttons; requires two bot applications |
| **Embeds with author** | `{ embeds: [{ author: { name, icon_url } }] }` | Single bot, but different visual style, less natural |

**Decision: Dual bots.** Both Master and Blaster need to present action buttons (approve/deny,
clarify, etc.) and receive the resulting interactions. Webhooks cannot receive interactions,
so we need two full bot accounts.

### What Sidecar Should Handle

**Sidecar handles:**
- Commands: `/status`, `/help`, `/restart`
- Simple queries: "what time is it?", "hi"
- Meta questions: "what are you working on?"
- Clarifying questions before expensive work

**Agent handles:**
- Code tasks: "fix the bug in X"
- Complex reasoning
- Multi-step tasks
- Anything requiring tool use
