# Gemini Task Schema, Limits & Decomposition Patterns

Authoritative reference matching `core/src/gemini-tasks/model.ts`.

## Field Limits

| Field | Limit | Notes |
|---|---|---|
| `title` | `300` chars | Short, descriptive imperative title |
| `prompt` | `32768` bytes | Natural human implementation instructions + verification |
| `description` | `16384` bytes | Optional extra context |
| `summary` / `handoff` | `16384` bytes | Updated during execution / completion |
| `subtasks` | `40` items | Each item title `<= 240` chars, `acceptance <= 2000` chars, `evidence <= 1000` chars |
| `dependsOn` | `50` entries | Per-edge `note <= 500` chars |
| `tags` | `20` tags | Each tag `<= 40` chars |
| `requestId` | `128` chars | Idempotency key; safe retries |

## Valid Enums

- **`priority`**: `low` | `med` | `high` | `critical`
- **`targetRuntime`**: `any` | `gemini-task` | `gemini-chat` | `antigravity-local` | `antigravity-web`
- **`geminiMode`**: `task` | `chat`
- **`dependsOn[].kind`**:
  - `depends-on` — blocking edge; target remains `blocked` until upstream satisfies `requiredStatus`
  - `soft-depends-on` — advisory ordering & handoff link (non-blocking)
  - `relates-to` — informational reference (non-blocking)
- **`dependsOn[].requiredStatus`** (for `depends-on`): `completed` (default) | `any-report`
- **`subtasks[].status`**: `pending` | `in_progress` | `blocked` | `completed` | `skipped` | `failed`

## Enforcement & Error Codes

| Error Code | HTTP | Meaning |
|---|---|---|
| `CYCLE_DETECTED` | `409` | Cross-task directed dependency cycle |
| `SELF_DEPENDENCY` | `409` | Task depends on itself |
| `EXCLUSIVE_CONFLICT` | `409` | Another active task holds the same `exclusiveKey` |
| `SUBTASKS_INCOMPLETE` | `409` | Parent marked `completed` while `required: true` sub-tasks remain unfinished |
| `SUBTASK_DEPENDENCIES_UNMET` | `409` | Sub-task marked `completed` before its `dependsOn` prerequisites |
| `SUBTASK_CYCLE_DETECTED` | `409` | Cycle inside `subtasks[].dependsOn` |
| `SUBTASK_SELF_DEPENDENCY` | `409` | Sub-task depends on itself |
| `REQUIRED_SUBTASK_PROTECTED` | `403` | `ownerToken` self-report tried to delete/downgrade an `author` required sub-task |
| `OWNER_MISMATCH` | `403` | Write attempted with wrong/missing `ownerToken` |

## Decomposition Templates

### 1. Parallel Fan-Out + Fan-In Synthesis
Two independent tasks run concurrently across accounts in `parallelGroup`, then a third task synthesizes after both complete:

```json
{
  "tasks": [
    {
      "ref": "api-impl",
      "requestId": "feat-x-api-v1",
      "title": "Add REST endpoints for feature X",
      "prompt": "Implement GET/POST /feature-x routes, validation, and unit tests. Verify npm run build passes and report changed files and API shapes in handoff.",
      "priority": "high",
      "project": "my-app",
      "repo": "org/my-app",
      "branch": "feat/x",
      "targetRuntime": "gemini-task",
      "connectorMention": "Lm Assist",
      "parallelGroup": "feature-x",
      "tags": ["feature-x", "backend"],
      "subtasks": [
        { "id": "st_1", "title": "Implement route handlers", "required": true },
        { "id": "st_2", "title": "Add unit tests and verify build", "dependsOn": ["st_1"], "required": true, "key": true }
      ]
    },
    {
      "ref": "ui-impl",
      "requestId": "feat-x-ui-v1",
      "title": "Build UI panel for feature X",
      "prompt": "Add the FeatureXPanel component against the agreed API contract with loading/empty/error states and render tests.",
      "priority": "high",
      "project": "my-app",
      "repo": "org/my-app",
      "branch": "feat/x",
      "targetRuntime": "gemini-task",
      "connectorMention": "Lm Assist",
      "parallelGroup": "feature-x",
      "tags": ["feature-x", "frontend"],
      "subtasks": [
        { "id": "st_1", "title": "Create FeatureXPanel component", "required": true },
        { "id": "st_2", "title": "Add render test and confirm build", "dependsOn": ["st_1"], "required": true, "key": true }
      ]
    },
    {
      "ref": "e2e-verify",
      "requestId": "feat-x-e2e-v1",
      "title": "Run end-to-end verification for feature X",
      "prompt": "Read handoff notes from api-impl and ui-impl, wire any remaining glue, run live E2E verification, and summarize results.",
      "priority": "med",
      "project": "my-app",
      "repo": "org/my-app",
      "branch": "feat/x",
      "targetRuntime": "any",
      "connectorMention": "Lm Assist",
      "dependsOn": [
        { "taskId": "api-impl", "kind": "depends-on", "requiredStatus": "completed", "note": "Needs REST routes" },
        { "taskId": "ui-impl", "kind": "depends-on", "requiredStatus": "completed", "note": "Needs UI panel" }
      ],
      "tags": ["feature-x", "e2e"],
      "subtasks": [
        { "id": "st_1", "title": "Verify live API + UI integration", "required": true, "key": true }
      ]
    }
  ]
}
```

### 2. Sequential Pipeline with Early `any-report` Handoff
Downstream task starts as soon as upstream posts its first progress report containing the agreed contract:

```json
{
  "dependsOn": [
    { "taskId": "gt_upstream1", "kind": "depends-on", "requiredStatus": "any-report", "note": "Unblocks once schema draft is reported" }
  ]
}
```

### 3. Shared-Branch / Live-Service `exclusiveKey` Serialization
Two independent tasks that both commit to `main` or restart the same service share an `exclusiveKey` so only one executes at a time:

```json
{
  "exclusiveKey": "org/my-app:deploy-prod"
}
```
