# Agent-Spaces / Control-Plane Interactive Session Model (Reference)

**Status:** canonical terminology + conceptual data model agreed in conversation (pre‑persistence-shape).  
**Scope:** session/process/terminal concepts for **interactive creation + resume**, including first‑class **tmux pane** and **ghostty surface** support.  
**Non‑goals (for this document):** implementation details, feature proposals, persistence layout, UI flows.

---

## 1) System components (context)

**Control-plane (CP)**  
Owns canonical *session identity* and orchestration state. Tracks active runtime bindings to processes and terminals.

**Agent-spaces (ASP)**  
Mostly stateless. Produces harness invocations and executes nonInteractive (SDK) turns. It should not know about tmux or ghostty.

**Ghostmux / scriptable Ghostty**  
System responsible for creating/managing Ghostty terminal surfaces (Ghostty panes/tabs/windows). A Ghostty surface exposes a stable identifier via environment:

- `GHOSTTY_SURFACE_UUID` (example: `69B29AB8-3EE9-4A93-85F4-CD8D88878B82`)

**tmux**  
Optional host for an interactive PTY. CP tracks a **tmux pane** reference so it can reattach.

---

## 2) Canonical terminology (glossary)

The intent is to keep the word **“session”** *exclusive to control-plane* vocabulary. Outside CP, use “continuation key,” “process,” “pane,” “surface,” etc.

### Core CP concept

**CP session (`CpSession`)**  
Canonical orchestration record with stable identity (`cpSessionId`) that exists **before** any provider continuation key is known. It references:
- provider domain (Anthropic vs OpenAI)
- optional provider-native continuation key once discovered
- *active* bindings to a harness process, tmux pane, and ghostty surface

### Harness continuation and runtime

**Harness continuation key (`HarnessContinuationKey`)**  
Provider-native opaque continuation pointer. It is:

- **typed to a provider domain** (`anthropic` vs `openai`)
- **untyped within a provider**: multiple harness frontends under the same provider domain (e.g., Anthropic Agent SDK + Claude Code CLI) may continue the same key without conversion/fork
- **not portable across providers by design** (e.g., do **not** move a Claude Code conversation to a Codex CLI harness)

> Constraint: the continuation key may not exist until after the first successful LLM turn. Therefore CP must support sessions with `continuationKey` absent.

**Harness process (`HarnessProcess`)**  
An in-flight runtime execution of a harness frontend (CLI or SDK) “running/continuing” a CP session’s continuation key (if known). The harness process is the authoritative source of *running vs exited* state.

### Terminal attachment primitives

**tmux pane (`TmuxPaneRef`)**  
A reference to a tmux pane hosting (or capable of hosting) a PTY-backed harness process. This is *reattach metadata*; it does not define process lifecycle.

**ghostty surface (`GhosttySurfaceId`)**  
A Ghostty UI surface (pane/tab/window) that renders a single interactive PTY-backed session at a time. Canonical noun is **surface**.

---

## 3) Modes and axes

Two orthogonal axes are required to avoid conflating “headless” with “no PTY”.

### Interaction mode (semantic contract)
- `interactive`: human-in-the-loop terminal interaction is expected/allowed
- `headless`: no human interaction expected (may still run under a PTY)
- `nonInteractive`: purely programmatic; terminal attachment is not applicable

### IO mode (plumbing topology)
- `pty`: addressable PTY suitable for terminal attachment (directly or via tmux)
- `pipes`: stdin/stdout/stderr are pipes (no terminal semantics)
- `inherit`: inherits parent stdio (useful for inline execution under an existing terminal)

### Execution target (placement)
Supports future remote processes and remote tmux panes with minimal commitment:
- `local`
- `remote` with opaque `remoteRef` (CP-resolved)

---

## 4) Conceptual model diagrams (ASCII)

### 4.1 Layering / responsibilities (high-level)

```
+--------------------------------------------------------------+
|                        Control-plane (CP)                     |
|  CpSession (cpSessionId)                                      |
|   - provider                                                  |
|   - continuationKey? (late-bound)                             |
|   - active bindings: HarnessProcess? / tmux pane? / surface?  |
+----------------------------+---------------------------------+
                             |
                             v
+--------------------------------------------------------------+
|                    HarnessProcess (runtime)                   |
|  - frontend (claude-code / codex-cli / agent-sdk / ...)       |
|  - interactionMode + ioMode + execTarget                      |
|  - status: starting/running/exited/unknown                     |
|  - optional: tmux pane ref / ghostty surface id                |
+-------------------+------------------------------------------+
                    |
          (PTY-backed only)
                    v
+-------------------+-------------------+
| tmux pane (optional)                  |
| - execTarget (where tmux lives)       |
| - paneId (reattach handle)            |
+-------------------+-------------------+

+-------------------+-------------------+
| ghostty surface (optional)            |
| - GHOSTTY_SURFACE_UUID                |
| - renders exactly one session (active)|
+---------------------------------------+
```

### 4.2 Active bindings & cardinalities (active uniqueness)

At any given moment (active state; history is allowed):

```
           (active) 0..1
CpSession -----------------> HarnessProcess

           (active) 0..1
CpSession -----------------> TmuxPaneRef

           (active) 0..1
CpSession -----------------> GhosttySurfaceId

GhosttySurfaceId <---------> CpSession
           (active) 0..1      (active) 0..1
```

### 4.3 Attachment validity rules (PTY gating)

```
ioMode != 'pty'
   => MUST NOT have: tmuxPane, ghosttySurfaceId

ioMode == 'pty'
   => MAY have: tmuxPane
   => MAY have: ghosttySurfaceId  (if interactionMode != 'nonInteractive')
```

---

## 5) Invariants and constraints (normative)

### 5.1 Active uniqueness invariants
- **Ghostty surface ↔ CP session is 1:1 (active binding):**  
  A CP session has **0 or 1** active `ghosttySurfaceId`, and a ghostty surface is bound to **0 or 1** CP session at a time.

- **Within a CP session, active bindings are 0..1 each:**  
  `HarnessProcess`, `TmuxPaneRef`, `GhosttySurfaceId` are each optional and singular in the active state.

### 5.2 Process lifecycle authority
- Running/exited state is determined by the **harness process** (local PID or remote handle).  
- A **tmux pane** is **reattach metadata only**, not lifecycle authority.

### 5.3 Continuation key availability
- `continuationKey` may be absent until after the first successful LLM turn.  
- CP session identity (`cpSessionId`) must therefore exist independently of provider continuation key.

### 5.4 Provider typing and portability constraints
- Continuation keys are **typed to provider domain** (Anthropic vs OpenAI).  
- Continuation keys are **untyped within provider** (multiple harness frontends under the provider may continue the same key).  
- Cross-provider continuation is out of scope by design (no Claude Code → Codex CLI continuation).

---

## 6) Data model (TypeScript-style)

> This is the agreed **conceptual shape**, not persistence layout.

```ts
type CpSessionId = string;              // CP canonical UUID
type HarnessProcessId = string;         // UUID
type GhosttySurfaceId = string;         // $GHOSTTY_SURFACE_UUID
type HarnessContinuationKey = string;   // provider-native opaque continuation pointer

type ProviderDomain = 'anthropic' | 'openai';

type HarnessFrontend =
  | 'agent-sdk'
  | 'claude-code'
  | 'codex-cli'
  | 'pi-sdk';

type InteractionMode = 'interactive' | 'headless' | 'nonInteractive';
type IoMode = 'pty' | 'pipes' | 'inherit';

type ExecTargetRef =
  | { kind: 'local' }
  | { kind: 'remote'; remoteRef: string };

type ProcessStatus = 'starting' | 'running' | 'exited' | 'unknown';

type HarnessContinuationRef = {
  provider: ProviderDomain;
  continuationKey?: HarnessContinuationKey; // absent until first successful turn when applicable
};

type TmuxPaneRef = {
  execTarget: ExecTargetRef;
  paneId: string; // canonical pane id/target, e.g. "%42"
};

type HarnessProcess = {
  processId: HarnessProcessId;
  cpSessionId: CpSessionId;

  provider: ProviderDomain;
  frontend: HarnessFrontend;

  continuationKey?: HarnessContinuationKey;
  interactionMode: InteractionMode;
  ioMode: IoMode;

  execTarget: ExecTargetRef;
  nativeHandle?: string; // local PID string or opaque remote handle

  status: ProcessStatus;
  startedAt: number;
  exitedAt?: number;
  exitCode?: number;

  tmuxPane?: TmuxPaneRef;                // only if ioMode === 'pty'
  ghosttySurfaceId?: GhosttySurfaceId;   // only if ioMode === 'pty' and interactionMode !== 'nonInteractive'
};

type CpSession = {
  cpSessionId: CpSessionId;
  projectId: string;

  harness: HarnessContinuationRef;

  active?: {
    harnessProcessId?: HarnessProcessId;
    tmuxPane?: TmuxPaneRef;
    ghosttySurfaceId?: GhosttySurfaceId;
  };
};
```

---

## 7) Separation of concerns and contracts (CP ↔ Agent-spaces ↔ terminal systems)

### 7.1 Final boundary statement

- **Control-plane owns terminal/mux creation and manipulation:**  
  creating/attaching/detaching tmux panes, creating/binding ghostty surfaces, and maintaining the active bindings in `CpSession`.

- **Agent-spaces is not aware of tmux or ghostty:**  
  It should not create/manage surfaces or panes. It produces harness invocations and executes nonInteractive SDK turns.

- **SDK execution stays in agent-spaces:**  
  NonInteractive harness work is part of the harness backend boundary. CP orchestrates and persists CP session state + bindings.

### 7.2 Structured invocation contract (no shell parsing)

Agent-spaces should provide a structured **process invocation spec** that CP can spawn either:
- directly as an OS process, or
- inside a tmux pane (if `ioMode: 'pty'`), and optionally bind to a ghostty surface.

```ts
type ProcessInvocationSpec = {
  provider: ProviderDomain;
  frontend: HarnessFrontend;

  argv: string[];                    // authoritative command argv (no shell parsing)
  cwd: string;                       // working directory
  env: Record<string, string>;       // environment variables to apply/merge

  interactionMode: InteractionMode;  // interactive | headless | nonInteractive
  ioMode: IoMode;                    // pty | pipes | inherit

  continuationKey?: HarnessContinuationKey;  // resume context (if known)

  // Optional for UX only (copy/paste); not authoritative.
  displayCommand?: string;
};
```

---

## 8) Sample `CpSession` JSON instantiations (stress tests)

> These examples intentionally vary `continuationKey` presence and active bindings.

### A) New CP session; ghostty surface pre-bound; continuation key unknown
```json
{
  "cpSessionId": "cps_2f6e2f1a-3c2b-4a7e-9b6a-3c9e8b2b1c10",
  "projectId": "proj_alpha",
  "harness": { "provider": "anthropic" },
  "active": {
    "ghosttySurfaceId": "69B29AB8-3EE9-4A93-85F4-CD8D88878B82"
  }
}
```

### B) Interactive process in a tmux pane, rendered by a ghostty surface; continuation key known
```json
{
  "cpSessionId": "cps_6b9a1e0c-0e7b-4f7c-8bb2-6a0baf7b9f3e",
  "projectId": "proj_alpha",
  "harness": {
    "provider": "anthropic",
    "continuationKey": "cc_resume_01J9ZKQF6Y8P0K3A9T..."
  },
  "active": {
    "harnessProcessId": "hp_0b1e6a2f-4c40-4c55-ae60-6d86a7a1a6a2",
    "tmuxPane": { "execTarget": { "kind": "local" }, "paneId": "%42" },
    "ghosttySurfaceId": "A8D0E6C1-7C8E-4B3B-8B2C-9B39B1E9D0F1"
  }
}
```

### C) Headless run under PTY hosted in tmux; no ghostty surface bound
```json
{
  "cpSessionId": "cps_9d2c2c5a-52a1-4e85-9e2a-3e8ddf2c3a11",
  "projectId": "proj_alpha",
  "harness": {
    "provider": "anthropic",
    "continuationKey": "cc_resume_01J9ZKQF6Y8P0K3A9T..."
  },
  "active": {
    "harnessProcessId": "hp_84c5b8d8-00b3-4d56-9f1f-0f52b2c7a6d1",
    "tmuxPane": { "execTarget": { "kind": "local" }, "paneId": "%57" }
  }
}
```

### D) NonInteractive execution active; no tmux pane, no ghostty surface; continuation key unknown
```json
{
  "cpSessionId": "cps_1f7cdd2a-8c1a-4f3b-96a6-0d2e0f2c5f20",
  "projectId": "proj_alpha",
  "harness": { "provider": "anthropic" },
  "active": { "harnessProcessId": "hp_3d0f7d0a-2b9f-4f8f-9b03-4b7e5a0c1e22" }
}
```

### E) Quiescent resumable state; continuation key known; no active process/attachments
```json
{
  "cpSessionId": "cps_3aa0e7e4-0b8a-47a4-a0d7-b7b2b2a6fd2c",
  "projectId": "proj_alpha",
  "harness": {
    "provider": "openai",
    "continuationKey": "thread_2aQmV9mKkS0r9x..."
  }
}
```

### F) Remote tmux pane hosting a process; local ghostty surface bound (future-ready)
```json
{
  "cpSessionId": "cps_8c2d1c5e-0f3a-4c0a-8b8e-2d64a8b31e9a",
  "projectId": "proj_alpha",
  "harness": {
    "provider": "openai",
    "continuationKey": "thread_2aQmV9mKkS0r9x..."
  },
  "active": {
    "harnessProcessId": "hp_2cb4dbb7-0c74-4b87-aed2-3a8e0f9c1c77",
    "tmuxPane": {
      "execTarget": { "kind": "remote", "remoteRef": "node-prod-07" },
      "paneId": "%9"
    },
    "ghosttySurfaceId": "D0D73F8A-2D4C-4A2B-A7C1-8E5F8D6C3E10"
  }
}
```

---

## 9) Terminology mapping (from earlier phrasing)

```
"harness session"           -> HarnessContinuationKey (provider-native) + CP session (canonical)
"harness session id"        -> HarnessContinuationKey
"cp session"                -> CpSession
"harness process"           -> HarnessProcess
"host process (tmux)"       -> tmux pane (TmuxPaneRef)
"terminal surface"          -> ghostty surface (GhosttySurfaceId)
```

---

## 10) Open questions intentionally deferred (for future turns)

- Persistence shape (what is stored where; what is derived; indexing and recovery).
- How CP observes/reconciles `ProcessStatus` for local vs remote.
- Exact tmux `paneId` canonicalization rules (e.g., `%42` vs `session:win.pane` targets).
- How/when CP binds/unbinds a ghostty surface during create/resume flows.
