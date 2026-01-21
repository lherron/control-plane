# Agentchat Storage Architecture Study

**Date:** 2026-01-20
**Purpose:** Document the data storage architecture of the agentchat project for potential integration with control-plane
**Project Location:** `/Users/lherron/praesidium/agentchat`

---

## Executive Summary

Agentchat is a local-first multi-agent coordination CLI that uses SQLite with WAL mode for persistent storage. The architecture emphasizes:
- **Local-first design**: Single SQLite database per project (`.agentchat/chat.db`)
- **Concurrent access**: WAL mode + busy timeout for multi-agent scenarios
- **Append-only messaging**: Messages are never deleted, only deliveries track state
- **Soft locks**: Claims system for coordination without true file locking
- **Type safety**: Full TypeScript with strict mode across monorepo

The storage layer is well-structured, battle-tested with comprehensive concurrent access tests, and provides a solid reference for implementing similar patterns in control-plane.

---

## 1. Database Technology & Configuration

### 1.1 Technology Stack
- **Database Engine**: SQLite 3 via Bun's native `bun:sqlite` module
- **Journal Mode**: WAL (Write-Ahead Logging) for concurrent reads
- **Foreign Keys**: Enabled via `PRAGMA foreign_keys=ON`
- **Busy Timeout**: 3000ms default (configurable via `AGENTCHAT_BUSY_TIMEOUT_MS`)

### 1.2 Database Location
- **Path Pattern**: `<project-root>/.agentchat/chat.db`
- **Discovery**: Upward directory walk from cwd to find `.agentchat/` sentinel (falls back to `.git/` or cwd)
- **Singleton Pattern**: Global database instance available via `getGlobalDatabase()`

### 1.3 Connection Management
The `Database` class wraps Bun's native SQLite with automatic configuration:

```typescript
// From packages/database/src/connection.ts
export class Database {
  private db: BunDatabase;
  private readonly config: Required<DatabaseConfig>;

  constructor(config: DatabaseConfig) {
    // Open database with create option
    this.db = new BunDatabase(this.config.dbPath, { create: true });

    // Apply required PRAGMAs
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec("PRAGMA foreign_keys=ON;");
    this.db.exec(`PRAGMA busy_timeout=${this.config.busyTimeout};`);

    // Run migrations if enabled
    if (this.config.runMigrations) {
      runMigrations(this.db);
    }
  }
}
```

**Key Features:**
- PRAGMAs applied on every connection open
- Automatic migration execution
- Transaction helpers (`transaction<T>(fn)`)
- Prepared statement caching via `query()`

---

## 2. Database Schema

### 2.1 Schema Overview
Five core tables with focused responsibilities:
1. **meta** - Key-value metadata (schema version tracking)
2. **agents** - Registered agents per channel
3. **messages** - Append-only message log
4. **deliveries** - Per-recipient delivery tracking
5. **claims** - Advisory soft locks on paths

### 2.2 Table Definitions

#### 2.2.1 Meta Table
```sql
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```
- **Purpose**: Store database metadata (currently schema_version)
- **Usage**: Migration system tracks versions here

#### 2.2.2 Agents Table
```sql
CREATE TABLE IF NOT EXISTS agents (
  channel TEXT NOT NULL,
  id TEXT NOT NULL,

  transport TEXT NOT NULL,
  target TEXT NOT NULL,

  active INTEGER NOT NULL DEFAULT 1,
  registered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  deregistered_at TEXT,

  guard_prefix TEXT NOT NULL DEFAULT '# ',
  enter_policy TEXT NOT NULL DEFAULT 'dm-only',
  max_inject_chars INTEGER NOT NULL DEFAULT 1200,

  metadata TEXT,
  PRIMARY KEY (channel, id)
);
```

**Key Concepts:**
- **Compound Primary Key**: `(channel, id)` allows same agent ID across channels
- **Soft Delete**: `active=0` instead of row deletion (preserves history)
- **Presence Derived**: Not stored; calculated from `last_seen + TTL`
- **Upsert Semantics**: `INSERT OR REPLACE` preserves `registered_at` on reactivation

**Timestamps (ISO8601 UTC):**
- `registered_at`: Initial registration time (preserved on reactivation)
- `updated_at`: Last modification time
- `last_seen`: Last heartbeat/activity (used for presence calculation)
- `deregistered_at`: When set to `active=0` (nullable)

**Preferences:**
- `guard_prefix`: Prefix for injected messages (default `"# "`)
- `enter_policy`: When to press Enter (`"always" | "never" | "dm-only"`)
- `max_inject_chars`: Max characters for injection (truncation point)

#### 2.2.3 Messages Table
```sql
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  timestamp TEXT NOT NULL,

  kind TEXT NOT NULL DEFAULT 'chat',
  from_agent TEXT NOT NULL,
  to_agent TEXT,
  thread_id TEXT,
  content TEXT NOT NULL,
  meta TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_channel_time
  ON messages(channel, timestamp);
```

**Design Principles:**
- **Append-Only**: Messages never deleted (except via manual cleanup for testing)
- **No Foreign Keys**: Intentional to allow history retention even after agent deregistration
- **Full Content Storage**: Entire message stored; truncation only happens at delivery time
- **Flexible Metadata**: JSON string in `meta` column for extensibility

**Message Kinds:**
- `chat`: Broadcast messages
- `dm`: Direct messages
- `claim`: Claim notifications
- `release`: Release notifications
- `question`, `status`, `system`: Extension points

**Broadcasting:**
- Broadcast: `to_agent IS NULL`
- Direct message: `to_agent` set to specific agent ID

#### 2.2.4 Deliveries Table
```sql
CREATE TABLE IF NOT EXISTS deliveries (
  message_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  to_agent TEXT NOT NULL,

  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  delivered_at TEXT,

  PRIMARY KEY (message_id, channel, to_agent),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (channel, to_agent) REFERENCES agents(channel, id)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_channel_status
  ON deliveries(channel, status);
```

**Delivery State Machine:**
1. `pending` → Initial state
2. `pending` → `delivered` (on successful delivery)
3. `pending` → `failed` (on transport error)
4. `failed` → `delivered` (on retry success via `agentchat sync`)

**Atomicity:**
- Message + deliveries created in single transaction
- Delivery attempts happen **after** commit to avoid rollback issues

**Retry Logic:**
- `attempts` counter increments on each attempt
- `last_error` stores last failure reason
- `delivered_at` timestamp set on success

#### 2.2.5 Claims Table
```sql
CREATE TABLE IF NOT EXISTS claims (
  channel TEXT NOT NULL,
  path TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'file',
  agent_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  expires_at TEXT,
  note TEXT,

  PRIMARY KEY (channel, path),
  FOREIGN KEY (channel, agent_id) REFERENCES agents(channel, id)
);

CREATE INDEX IF NOT EXISTS idx_claims_channel_agent
  ON claims(channel, agent_id);
```

**Path Canonicalization:**
- All paths normalized to relative, forward-slash format
- Directories end with `/`, files do not
- Absolute paths rejected
- `..` escape attempts rejected

**Scope Types:**
- `file`: Claim on specific file
- `dir`: Claim on directory and all descendants

**Conflict Detection:**
- Exact path match from different agent = conflict
- Directory overlap: `dir` claim conflicts with any path under it
- Example: Claim on `src/` conflicts with `src/foo.ts`

**TTL Handling:**
- `expires_at` nullable (no expiry if NULL)
- Cleanup via `cleanupExpiredClaims()` called opportunistically
- Expired claims emit `release` messages with `meta.cause="ttl"`

### 2.3 Schema Versioning
```typescript
// From packages/database/src/migrations.ts
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: "Initial schema creation",
    up: INITIAL_SCHEMA_SQL,
  },
];

export const CURRENT_SCHEMA_VERSION =
  MIGRATIONS[MIGRATIONS.length - 1]!.version;
```

**Migration System:**
- Version stored in `meta` table as `schema_version`
- Each migration run in transaction
- Sequential version validation (must be N+1)
- Idempotent via `IF NOT EXISTS` in schema SQL

---

## 3. Data Models & Types

### 3.1 TypeScript Interfaces
```typescript
// From packages/database/src/types.ts

export interface AgentRow {
  channel: string;
  id: string;
  transport: string;
  target: string;
  active: number; // 0 or 1
  registered_at: string; // ISO8601
  updated_at: string;
  last_seen: string;
  deregistered_at: string | null;
  guard_prefix: string;
  enter_policy: EnterPolicy;
  max_inject_chars: number;
  metadata: string | null; // JSON
}

export interface MessageRow {
  id: number;
  channel: string;
  timestamp: string; // ISO8601
  kind: MessageKind;
  from_agent: string;
  to_agent: string | null;
  thread_id: string | null;
  content: string;
  meta: string | null; // JSON
}

export interface DeliveryRow {
  message_id: number;
  channel: string;
  to_agent: string;
  status: DeliveryStatus;
  attempts: number;
  last_error: string | null;
  delivered_at: string | null; // ISO8601
}

export interface ClaimRow {
  channel: string;
  path: string;
  scope: ClaimScope;
  agent_id: string;
  claimed_at: string; // ISO8601
  expires_at: string | null; // ISO8601
  note: string | null;
}
```

### 3.2 Shared Enums
```typescript
// From packages/shared/src/types.ts

export type MessageKind =
  | "chat"
  | "dm"
  | "claim"
  | "release"
  | "question"
  | "status"
  | "system";

export type DeliveryStatus =
  | "pending"
  | "delivered"
  | "failed";

export type ClaimScope =
  | "file"
  | "dir";

export type EnterPolicy =
  | "always"
  | "never"
  | "dm-only";
```

---

## 4. Data Access Patterns

### 4.1 Agent Lifecycle

#### Registration (Upsert Pattern)
```typescript
// From packages/database/src/agents.ts
export function registerAgent(
  db: Database,
  input: AgentInput,
  options: RegisterAgentOptions = {}
): AgentRow {
  const now = nowISO8601();
  const existing = getAgent(db, input.channel, input.id);

  // Safety guard: refuse if existing active agent is online
  if (existing && existing.active === 1 && !force) {
    const presence = getPresence(existing, onlineTTL);
    if (presence === "online") {
      throw new ValidationError(
        `Agent '${input.id}' is already registered and online. Use --force to override.`
      );
    }
  }

  // Preserve registered_at on reactivation
  const registeredAt = existing?.registered_at ?? now;

  // INSERT OR REPLACE for upsert
  db.prepare(`
    INSERT OR REPLACE INTO agents (
      channel, id, transport, target,
      active, registered_at, updated_at, last_seen, deregistered_at,
      guard_prefix, enter_policy, max_inject_chars, metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.channel, input.id, input.transport, input.target,
    1, registeredAt, now, now, null,
    guardPrefix, enterPolicy, maxInjectChars, metadata
  );

  return getAgentOrThrow(db, input.channel, input.id);
}
```

#### Presence Calculation (Derived, Not Stored)
```typescript
export function getPresence(
  agent: AgentRow,
  onlineTTL: string,
  now?: Date
): PresenceStatus {
  if (agent.active !== 1) {
    return "offline";
  }

  if (isWithinTTL(agent.last_seen, onlineTTL, now)) {
    return "online";
  }

  return "offline";
}
```

**Key Insight:** Presence is calculated on-demand, not stored. This avoids staleness issues and simplifies the data model.

#### Heartbeat (Last Seen Update)
```typescript
export function touchLastSeen(
  db: Database,
  channel: string,
  id: string
): void {
  const now = nowISO8601();
  const stmt = db.prepare(
    "UPDATE agents SET last_seen = ?, updated_at = ? WHERE channel = ? AND id = ?"
  );
  const result = stmt.run(now, now, channel, id);

  if (result.changes === 0) {
    throw new NotRegisteredError(id);
  }
}
```

**Usage:** Called from register, send, dm, claim, release, heartbeat, sync commands

### 4.2 Messaging & Delivery

#### Broadcast Message Creation
```typescript
// From packages/database/src/messages.ts
export function createBroadcastMessage(
  db: Database,
  channel: string,
  fromAgent: string,
  content: string,
  opts?: { kind?: MessageKind; meta?: Record<string, unknown> | null; threadId?: string | null }
): MessageRow {
  // Update sender's last_seen
  touchLastSeen(db, channel, fromAgent);

  // Get all active agents except sender
  const activeAgents = getActiveAgents(db, channel);
  const recipientIds = activeAgents
    .filter(a => a.id !== fromAgent)
    .map(a => a.id);

  // Create message and deliveries atomically
  const txn = db.transaction(() => {
    const message = createMessage(db, {
      channel,
      fromAgent,
      content,
      kind: opts?.kind ?? "chat",
      meta: opts?.meta,
      threadId: opts?.threadId,
    });

    createDeliveries(db, message.id, channel, recipientIds);

    return message;
  });

  return txn();
}
```

**Atomicity:** Message row + N delivery rows created in single transaction

#### Delivery Attempt
```typescript
export async function attemptDelivery(
  db: Database,
  delivery: DeliveryRow,
  message: MessageRow,
  options: AttemptDeliveryOptions = {}
): Promise<DeliveryAttemptResult> {
  const recipient = getAgent(db, channel, toAgentId);
  if (!recipient || recipient.active === 0) {
    return { success: false, error: "Recipient inactive" };
  }

  // Prepare message with recipient's preferences
  const preparedMessage = prepareMessageForInjection({
    kind: message.kind,
    messageId: message.id,
    fromAgent: message.from_agent,
    content: message.content,
    maxInjectChars: recipient.max_inject_chars,
    guardPrefix: guardPrefixOverride ?? recipient.guard_prefix,
  });

  // Determine Enter behavior
  const shouldEnter = shouldPressEnter(
    recipient.enter_policy,
    message.kind,
    enterOverride
  );

  try {
    // Get transport and send
    const transport = getTransportByNameOrThrow(recipient.transport);
    await transport.send(recipient.target, preparedMessage, { enter: shouldEnter });

    // Mark as delivered
    markDeliveryDelivered(db, message.id, channel, toAgentId);
    return { success: true };
  } catch (error) {
    // Mark as failed
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    markDeliveryFailed(db, message.id, channel, toAgentId, errorMessage);
    return { success: false, error: errorMessage };
  }
}
```

**Error Handling:** Transport failures update delivery status without affecting message row

### 4.3 Claims System

#### Claim Creation with Conflict Detection
```typescript
// From packages/database/src/claims.ts
export function createClaim(
  db: Database,
  channel: string,
  agentId: string,
  inputPath: string,
  scope: ClaimScope,
  opts: CreateClaimOptions = {}
): CreateClaimResult {
  const { ttl, note, force = false } = opts;

  // Canonicalize path
  const canonical = canonicalizePathOrThrow(inputPath, { scope: scope as PathScope });
  const path = canonical.path;

  // Update last_seen
  touchLastSeen(db, channel, agentId);

  // Clean up expired claims first
  cleanupExpiredClaims(db, channel);

  // Calculate expires_at if TTL provided
  const expiresAt = ttl ? addDuration(nowISO8601(), ttl) : null;

  // Check for existing claim on this path
  const existingClaim = getClaimByPath(db, channel, path, { includeExpired: true });
  let overrode: string | null = null;
  let refreshed = false;

  // Transaction for atomic claim + message creation
  const txn = db.transaction((): { claim: ClaimRow; message: MessageRow } => {
    if (existingClaim) {
      if (existingClaim.agent_id === agentId || isExpired(existingClaim.expires_at)) {
        // Same agent or expired - treat as refresh
        refreshed = existingClaim.agent_id === agentId && !isExpired(existingClaim.expires_at);
        // UPDATE claim row
      } else {
        // Different agent and not expired - conflict
        if (!force) {
          throw new ClaimConflictError(
            `Path '${path}' is already claimed by '${existingClaim.agent_id}'`,
            existingClaim.agent_id,
            existingClaim.path,
            existingClaim.note,
            existingClaim.expires_at
          );
        }
        // Force override
        overrode = existingClaim.agent_id;
      }
    } else {
      // No existing claim - check for conflicts with other paths
      const conflict = findConflictingClaim(db, channel, path, scope, agentId);
      if (conflict && !force) {
        throw new ClaimConflictError(
          `Path '${path}' conflicts with existing claim on '${conflict.path}'`,
          conflict.agent_id,
          conflict.path,
          conflict.note,
          conflict.expires_at
        );
      }
    }

    // Insert/update claim
    // Create broadcast message
    const message = createBroadcastMessage(db, channel, agentId, path, {
      kind: "claim",
      meta: { note, overrode, expires_at: expiresAt, refreshed }
    });

    return { claim, message };
  });

  return txn();
}
```

**Conflict Detection Algorithm:**
```typescript
export function findConflictingClaim(
  db: Database,
  channel: string,
  path: string,
  scope: ClaimScope,
  excludeAgent: string
): ClaimRow | null {
  // Get all claims in channel from other agents
  const claims = db.prepare(`
    SELECT * FROM claims
    WHERE channel = ? AND agent_id != ?
  `).all(channel, excludeAgent) as ClaimRow[];

  const now = new Date();

  for (const claim of claims) {
    // Skip expired claims
    if (isExpired(claim.expires_at, now)) {
      continue;
    }

    // Check for conflict using pathsConflict utility
    if (pathsConflict(path, scope, claim.path, claim.scope)) {
      return claim;
    }
  }

  return null;
}
```

### 4.4 Query Patterns

#### Message History
```typescript
export function getMessages(
  db: Database,
  channel: string,
  opts?: GetMessagesOptions
): MessageRow[] {
  const conditions: string[] = ["channel = ?"];
  const params: (string | number)[] = [channel];

  if (opts?.since) {
    conditions.push("timestamp >= ?");
    params.push(opts.since);
  }

  if (opts?.kind) {
    conditions.push("kind = ?");
    params.push(opts.kind);
  }

  if (opts?.fromAgent) {
    conditions.push("from_agent = ?");
    params.push(opts.fromAgent);
  }

  if (opts?.toAgent) {
    // Include broadcasts (to_agent IS NULL) and DMs to this agent
    conditions.push("(to_agent IS NULL OR to_agent = ?)");
    params.push(opts.toAgent);
  }

  let sql = `
    SELECT * FROM messages
    WHERE ${conditions.join(" AND ")}
    ORDER BY timestamp DESC
  `;

  // Apply limit
  if (!opts?.all && opts?.last) {
    sql += ` LIMIT ${opts.last}`;
  } else if (!opts?.all) {
    sql += " LIMIT 50"; // Default limit
  }

  const stmt = db.prepare(sql);
  const results = stmt.all(...params) as MessageRow[];

  // Return in chronological order
  return results.reverse();
}
```

**Index Usage:** `idx_messages_channel_time` optimizes time-based queries

#### Pending Deliveries with JOIN
```typescript
export function getPendingDeliveries(
  db: Database,
  channel: string,
  opts?: GetPendingDeliveriesOptions
): DeliveryWithMessage[] {
  const sql = `
    SELECT
      d.message_id, d.channel, d.to_agent, d.status, d.attempts, d.last_error, d.delivered_at,
      m.id, m.channel as m_channel, m.timestamp, m.kind, m.from_agent,
      m.to_agent as m_to_agent, m.thread_id, m.content, m.meta
    FROM deliveries d
    JOIN messages m ON d.message_id = m.id
    WHERE d.channel = ? AND d.status IN ('pending', 'failed')
    ORDER BY m.timestamp ASC
  `;

  const rows = stmt.all(channel);

  // Map to DeliveryWithMessage structure
  return rows.map(row => ({
    message_id: row.message_id,
    channel: row.channel,
    to_agent: row.to_agent,
    status: row.status,
    // ... etc
    message: {
      id: row.id,
      channel: row.m_channel,
      // ... etc
    }
  }));
}
```

---

## 5. Concurrency & Real-Time Sync

### 5.1 WAL Mode Benefits
```sql
PRAGMA journal_mode=WAL;
```

**Advantages:**
- Multiple readers can access database simultaneously without blocking
- Writers don't block readers
- Better performance for workloads with many reads
- Automatic checkpointing handles WAL file growth

**Trade-offs:**
- Slightly more complex file management (`.db`, `.db-wal`, `.db-shm`)
- Not suitable for network filesystems (but agentchat is local-first)

### 5.2 Busy Timeout
```sql
PRAGMA busy_timeout=3000;
```

**Purpose:** When a write lock is needed, wait up to 3000ms for lock to become available instead of immediately failing

**Tested Scenario:**
```typescript
// From concurrent.test.ts
test("busy_timeout allows waiting writers to succeed", async () => {
  const db1 = new Database({ dbPath, busyTimeout: 2000 });
  const db2 = new Database({ dbPath, busyTimeout: 2000 });

  // Both connections try to write
  const promise1 = new Promise<void>(resolve => {
    db1.transaction(() => {
      registerAgent(db1.raw, { channel, id: "agent-from-db1", ... });
    });
    resolve();
  });

  const promise2 = new Promise<void>(resolve => {
    db2.transaction(() => {
      registerAgent(db2.raw, { channel, id: "agent-from-db2", ... });
    });
    resolve();
  });

  await Promise.all([promise1, promise2]);

  // Both writes should succeed (order may vary)
  // Verify both agents were registered
});
```

### 5.3 No Built-in Real-Time Sync
**Important:** Agentchat does **not** have automatic real-time synchronization. Changes are only visible:
1. On next query (clients poll manually)
2. Via `agentchat watch` command (polls database in loop)

**Watch Implementation:**
```typescript
// Pseudocode from CLI
async function watch(channel: string, opts: WatchOptions) {
  let lastSeenId = getLastMessageId(db, channel);

  while (true) {
    const newMessages = getMessages(db, channel, {
      since: lastSeenId
    });

    for (const msg of newMessages) {
      if (opts.mentions && !msg.content.includes(opts.mentions)) {
        continue;
      }

      console.log(formatMessage(msg));

      if (opts.notify) {
        sendNotification(`New message from ${msg.from_agent}`, msg.content);
      }

      lastSeenId = Math.max(lastSeenId, msg.id);
    }

    await sleep(opts.interval ?? 1000);
  }
}
```

**Implication for Control-Plane:** If we want real-time updates, we'll need to add:
- WebSocket layer for push notifications
- Event emitter pattern in database layer
- Change tracking (potentially via SQLite triggers or application-level)

---

## 6. Caching Strategies

### 6.1 Prepared Statement Caching
```typescript
// From Database class
query(sql: string) {
  return this.db.query(sql); // Bun caches prepared statements
}
```

**Bun's `query()` method:** Automatically caches compiled SQL statements for reuse

### 6.2 No Application-Level Caching
**Key Finding:** Agentchat does **not** implement:
- In-memory caches of agents, messages, or claims
- LRU caches
- Query result caching

**Rationale:**
- SQLite is fast enough for local-first use case
- Caching would introduce complexity and staleness issues
- Multiple processes would need cache invalidation mechanism

**Exception:** Global singleton database instance via `getGlobalDatabase()` reuses connection

### 6.3 Connection Pooling Pattern
```typescript
// From concurrent.test.ts - Connection pool example
test("connections can be reused safely", async () => {
  const pool: Database[] = [];
  const poolSize = 3;

  // Create connection pool
  for (let i = 0; i < poolSize; i++) {
    pool.push(new Database({ dbPath, busyTimeout: 5000 }));
  }

  // Perform operations using pool connections in round-robin
  const operations = [];
  for (let i = 0; i < 15; i++) {
    const conn = pool[i % poolSize]!;
    operations.push(
      (() => {
        const agent = getAgent(conn.raw, channel, "pool-test-agent");
        return agent !== null;
      })()
    );
  }

  const results = await Promise.all(operations);
  expect(results.every(r => r === true)).toBe(true);

  // Cleanup pool
  pool.forEach(conn => conn.close());
});
```

**Pattern:** Pre-create N connections, reuse round-robin for operations

---

## 7. Integration Considerations for Control-Plane

### 7.1 Architectural Similarities
| Aspect | Agentchat | Control-Plane |
|--------|-----------|---------------|
| **Database** | SQLite + WAL | SQLite + WAL (existing) |
| **Language** | TypeScript | TypeScript |
| **Runtime** | Bun | Bun (for CLI), Node (for services) |
| **Concurrency** | Multi-process via WAL | Multi-process + WebSocket |
| **Schema Versioning** | Migration system | (To be evaluated) |

### 7.2 Potential Adoption Patterns

#### Pattern A: Monorepo Package Structure
```
control-plane/
  packages/
    database/          # Shared database utilities (like agentchat)
      src/
        schema.ts      # Schema definitions
        migrations.ts  # Migration system
        connection.ts  # Database class wrapper
    control-plane/     # Existing control plane package
    gateway-core/      # Existing gateway package
```

**Pros:**
- Clean separation of concerns
- Reusable database layer across packages
- Easier testing in isolation

**Cons:**
- More package setup overhead
- Need to coordinate TypeScript project references

#### Pattern B: Direct Schema Inspiration
Adopt key concepts without full package structure:
- WAL mode configuration
- Migration system with version tracking
- Transaction wrapper pattern
- Prepared statement caching

#### Pattern C: Hybrid Repository Pattern
Create repository classes for each entity (similar to agentchat's approach):
```typescript
// control-plane/src/repositories/space-repository.ts
export class SpaceRepository {
  constructor(private db: Database) {}

  create(space: SpaceInput): Space {
    return this.db.transaction(() => {
      const row = this.db.query(`
        INSERT INTO spaces (id, name, path, ...)
        VALUES (?, ?, ?, ...)
      `).run(...);
      return this.getById(row.lastInsertRowid);
    });
  }

  getById(id: string): Space | null {
    return this.db.query(`
      SELECT * FROM spaces WHERE id = ?
    `).get(id) as Space | null;
  }
}
```

### 7.3 Key Lessons for Control-Plane

#### Lesson 1: Presence as Derived State
Instead of storing `online` status, calculate it from `last_seen + TTL`:
```typescript
function isSpaceActive(space: Space, ttl: number): boolean {
  return Date.now() - new Date(space.last_heartbeat).getTime() < ttl;
}
```

#### Lesson 2: Soft Deletes Preserve History
Use `active` flag instead of DELETE for entities that might be referenced:
```sql
UPDATE spaces SET active = 0, deactivated_at = ? WHERE id = ?
```

#### Lesson 3: Atomic Message + Delivery Creation
Always create message and its deliveries in same transaction:
```typescript
db.transaction(() => {
  const message = insertMessage(...);
  const recipients = getActiveConnections();
  for (const recipient of recipients) {
    insertDelivery(message.id, recipient.id);
  }
});
```

#### Lesson 4: Upsert Pattern for Idempotency
Use `INSERT OR REPLACE` to make registration idempotent:
```sql
INSERT OR REPLACE INTO agents (channel, id, ...)
VALUES (?, ?, ...)
```

#### Lesson 5: Index on Query Patterns
Create indexes matching actual query WHERE + ORDER BY:
```sql
-- If you query: WHERE channel = ? ORDER BY timestamp
CREATE INDEX idx_messages_channel_time ON messages(channel, timestamp);
```

#### Lesson 6: Cleanup at Strategic Points
Don't use timers for cleanup; opportunistically clean during related operations:
```typescript
function createClaim(...) {
  cleanupExpiredClaims(db, channel); // Clean before checking conflicts
  // ... rest of claim logic
}
```

### 7.4 Migration Path Considerations

#### Option 1: Gradual Adoption
1. Start with migration system (low risk, high value)
2. Add WAL mode configuration
3. Refactor existing repositories to use transaction pattern
4. Add prepared statement caching

#### Option 2: Fresh Database Layer
1. Create new `packages/database` package
2. Define schema from scratch with lessons learned
3. Write migration to import from old schema
4. Switch over in stages (space → bindings → runs → etc)

#### Option 3: Parallel Systems
1. Keep existing database layer
2. Add new agentchat-style layer for new features (e.g., conversations, projects)
3. Run both in parallel
4. Eventual consolidation if beneficial

---

## 8. Testing & Quality Assurance

### 8.1 Test Coverage
Agentchat has comprehensive test coverage across:
- **Unit tests**: Each utility function, data access method
- **Integration tests**: Full command flows, database interactions
- **Concurrent tests**: Multi-connection scenarios, race conditions
- **E2E tests**: CLI commands end-to-end

**Example Concurrent Test:**
```typescript
test("concurrent claims on same path - only one succeeds", async () => {
  // Register multiple agents
  for (let i = 0; i < 3; i++) {
    registerAgent(db.raw, { channel, id: `race-claimer-${i}`, ... });
  }

  // All agents try to claim the same path
  const claimPromises = [];
  for (let i = 0; i < 3; i++) {
    claimPromises.push(
      (() => {
        const conn = new Database({ dbPath, busyTimeout: 5000 });
        try {
          createClaim(conn.raw, channel, `race-claimer-${i}`, "contested/file.ts", "file");
          return { agentId: `race-claimer-${i}`, success: true };
        } catch (error) {
          if (error instanceof ClaimConflictError) {
            return { agentId: `race-claimer-${i}`, success: false };
          }
          throw error;
        } finally {
          conn.close();
        }
      })()
    );
  }

  const results = await Promise.all(claimPromises);

  // Exactly one should succeed
  const successes = results.filter(r => r.success);
  const failures = results.filter(r => !r.success);

  expect(successes.length).toBe(1);
  expect(failures.length).toBe(2);
});
```

### 8.2 Test Infrastructure
```typescript
// Test helper pattern
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agentchat-test-"));
}

beforeEach(() => {
  tempDir = createTempDir();
  dbPath = path.join(tempDir, "test.db");
});

afterEach(() => {
  cleanupTempDir(tempDir);
});
```

**Key Practices:**
- Isolated test databases (temp directories)
- Automatic cleanup in `afterEach`
- Helper factories for creating test data
- Explicit transaction testing (commit/rollback verification)

---

## 9. File Structure Reference

### 9.1 Monorepo Layout
```
agentchat/
├── packages/
│   ├── database/
│   │   ├── src/
│   │   │   ├── index.ts           # Exports all database functions
│   │   │   ├── schema.ts          # Table definitions as SQL strings
│   │   │   ├── migrations.ts      # Migration runner + version tracking
│   │   │   ├── connection.ts      # Database class wrapper
│   │   │   ├── types.ts           # TypeScript interfaces for rows
│   │   │   ├── agents.ts          # Agent lifecycle functions
│   │   │   ├── messages.ts        # Messaging + delivery functions
│   │   │   ├── claims.ts          # Claims system functions
│   │   │   └── __tests__/
│   │   │       ├── schema.test.ts
│   │   │       ├── connection.test.ts
│   │   │       ├── agents.test.ts
│   │   │       ├── messages.test.ts
│   │   │       ├── claims.test.ts
│   │   │       ├── concurrent.test.ts  # Concurrency scenarios
│   │   │       └── migrations.test.ts
│   │   └── package.json
│   └── shared/
│       ├── src/
│       │   ├── types.ts           # Shared enums (MessageKind, etc)
│       │   ├── errors.ts          # Custom error classes
│       │   ├── timestamp.ts       # ISO8601 utilities
│       │   ├── path.ts            # Path canonicalization
│       │   ├── validation.ts      # Validators
│       │   └── safety.ts          # Message sanitization
│       └── package.json
├── src/
│   ├── cli.ts                     # CLI entry point (Commander)
│   └── __tests__/
│       └── e2e/
│           └── cli.test.ts        # End-to-end CLI tests
├── package.json                   # Root package with workspaces
└── tsconfig.json                  # TypeScript config with project refs
```

### 9.2 Database Package Exports
```typescript
// packages/database/src/index.ts
export type {
  // Types
  AgentRow, MessageRow, DeliveryRow, ClaimRow,
  MessageKind, DeliveryStatus, ClaimScope,
  DatabaseConfig, Migration,
} from "./types.ts";

export {
  // Schema
  INITIAL_SCHEMA_SQL,
  REQUIRED_PRAGMAS,
} from "./schema.ts";

export {
  // Migrations
  CURRENT_SCHEMA_VERSION,
  runMigrations,
  hasPendingMigrations,
} from "./migrations.ts";

export {
  // Connection
  Database,
  openDatabase,
  getGlobalDatabase,
  closeGlobalDatabase,
} from "./connection.ts";

export {
  // Agents
  getAgent,
  getActiveAgents,
  getOnlineAgents,
  registerAgent,
  deregisterAgent,
  heartbeat,
  pruneAgents,
  touchLastSeen,
} from "./agents.ts";

export {
  // Messages
  createBroadcastMessage,
  createDirectMessage,
  getMessages,
  getMessage,
  getPendingDeliveries,
  attemptDelivery,
  syncDeliveries,
} from "./messages.ts";

export {
  // Claims
  createClaim,
  releaseClaim,
  getClaims,
  cleanupExpiredClaims,
} from "./claims.ts";
```

**Pattern:** Barrel exports from `index.ts` provide clean public API

---

## 10. Key Takeaways

### 10.1 What Works Well
1. **WAL Mode**: Enables concurrent reads without blocking
2. **Append-Only Messages**: Simplifies reasoning, preserves history
3. **Derived Presence**: Avoids staleness, single source of truth
4. **Soft Deletes**: Preserves referential integrity and history
5. **Transaction Wrappers**: Makes atomicity explicit and easy
6. **Migration System**: Simple, reliable, version-tracked
7. **TypeScript Strictness**: Catches bugs at compile time
8. **Comprehensive Tests**: Especially concurrent scenarios

### 10.2 What to Avoid
1. **No In-Memory Caching**: Risk of staleness, complexity
2. **No Timestamps as Numbers**: ISO8601 strings are human-readable
3. **No DELETE Cascades** (except deliveries): Preserve history
4. **No Network Filesystems**: WAL mode not suitable
5. **No Automatic Cleanup**: Opportunistic cleanup is sufficient

### 10.3 Integration Recommendations

For control-plane, I recommend:

#### Immediate (High Value, Low Risk)
1. **Adopt WAL Mode**: Add `PRAGMA journal_mode=WAL` to existing databases
2. **Implement Migration System**: Version-tracked schema changes
3. **Add Transaction Helpers**: Wrapper for atomic operations
4. **Use Prepared Statements**: Cache via `db.query()` pattern

#### Short Term (Medium Value, Medium Effort)
1. **Refactor to Repository Pattern**: One class per entity type
2. **Derived State Pattern**: Calculate presence/status instead of storing
3. **Soft Delete Pattern**: Use `active` flag for deactivation
4. **Opportunistic Cleanup**: Expire old records during related operations

#### Long Term (High Value, High Effort)
1. **Real-Time Sync Layer**: WebSocket push for changes (agentchat lacks this)
2. **Event Emitter Pattern**: Database layer emits events for changes
3. **Monorepo Package Split**: `packages/database` for shared utilities
4. **Comprehensive Concurrent Tests**: Test multi-process scenarios

---

## 11. References

### 11.1 Source Files
- **Schema**: `/Users/lherron/praesidium/agentchat/packages/database/src/schema.ts`
- **Connection**: `/Users/lherron/praesidium/agentchat/packages/database/src/connection.ts`
- **Agents**: `/Users/lherron/praesidium/agentchat/packages/database/src/agents.ts`
- **Messages**: `/Users/lherron/praesidium/agentchat/packages/database/src/messages.ts`
- **Claims**: `/Users/lherron/praesidium/agentchat/packages/database/src/claims.ts`
- **Migrations**: `/Users/lherron/praesidium/agentchat/packages/database/src/migrations.ts`
- **Concurrent Tests**: `/Users/lherron/praesidium/agentchat/packages/database/src/__tests__/concurrent.test.ts`
- **Implementation Plan**: `/Users/lherron/praesidium/agentchat/IMPLEMENTATION_PLAN.md`

### 11.2 Key Concepts
- **WAL Mode**: [SQLite WAL Documentation](https://www.sqlite.org/wal.html)
- **Busy Timeout**: [SQLite PRAGMA Documentation](https://www.sqlite.org/pragma.html#pragma_busy_timeout)
- **Upsert**: `INSERT OR REPLACE` pattern for idempotent operations
- **Derived State**: Calculate presence from `last_seen + TTL` instead of storing

---

**Document Version:** 1.0
**Last Updated:** 2026-01-20
**Author:** Claude (Claude Code session)
