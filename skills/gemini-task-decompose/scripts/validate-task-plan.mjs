#!/usr/bin/env node
/**
 * Local validator for lm-assist Gemini Task decomposition plans.
 *
 * Usage:
 *   node skills/gemini-task-decompose/scripts/validate-task-plan.mjs <plan.json> [--json]
 *   cat plan.json | node skills/gemini-task-decompose/scripts/validate-task-plan.mjs --stdin [--json]
 *
 * Validates schema limits, enums, idempotency keys, cross-task DAG cycles,
 * intra-task subtask DAG cycles, natural human prompt tone, and computes
 * topological `creationOrder`.
 */
import fs from 'node:fs';

const LIMITS = {
  MAX_TITLE_CHARS: 300,
  MAX_PROMPT_BYTES: 32768,
  MAX_DESCRIPTION_BYTES: 16384,
  MAX_SUBTASKS: 40,
  MAX_SUBTASK_TITLE_CHARS: 240,
  MAX_SUBTASK_ACCEPTANCE_CHARS: 2000,
  MAX_DEPS: 50,
  MAX_TAGS: 20,
  MAX_TAG_CHARS: 40,
  MAX_REQUEST_ID_CHARS: 128,
};

const VALID_PRIORITIES = new Set(['low', 'med', 'high', 'critical']);
const VALID_TARGET_RUNTIMES = new Set(['any', 'gemini-task', 'gemini-chat', 'antigravity-local', 'antigravity-web']);
const VALID_GEMINI_MODES = new Set(['task', 'chat']);
const VALID_DEP_KINDS = new Set(['depends-on', 'soft-depends-on', 'relates-to']);
const VALID_REQ_STATUS = new Set(['completed', 'any-report']);
const EXISTING_GT_ID_RE = /^gt_[a-z0-9_-]+$/i;
const ROBOTIC_PROMPT_RE = /\b(automated scheduler|auto-?dispatched by|scheduler tick|this is an automated prompt|cron job dispatched)\b/i;

function readInput(args) {
  const fileArg = args.find((a) => !a.startsWith('-'));
  if (args.includes('--stdin') || (!fileArg && !process.stdin.isTTY)) {
    return fs.readFileSync(0, 'utf8');
  }
  if (!fileArg) {
    throw new Error('Usage: validate-task-plan.mjs <plan.json> [--json] (or pass --stdin)');
  }
  return fs.readFileSync(fileArg, 'utf8');
}

function detectCyclesAndOrder(nodes, adjMap) {
  // Kahn's topological sort where edges point dependency -> dependent
  const inDegree = new Map();
  const dependents = new Map();
  for (const id of nodes) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }
  for (const id of nodes) {
    const deps = adjMap.get(id) || [];
    for (const dep of deps) {
      if (!inDegree.has(dep)) continue;
      inDegree.set(id, inDegree.get(id) + 1);
      dependents.get(dep).push(id);
    }
  }
  const queue = [];
  for (const id of nodes) {
    if (inDegree.get(id) === 0) queue.push(id);
  }
  const order = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    order.push(cur);
    for (const next of dependents.get(cur) || []) {
      const deg = inDegree.get(next) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  const remaining = nodes.filter((id) => !order.includes(id));
  return { order, cycleNodes: remaining };
}

export function validateTaskPlan(rawInput) {
  const errors = [];
  const warnings = [];
  const tasks = Array.isArray(rawInput)
    ? rawInput
    : rawInput && typeof rawInput === 'object' && Array.isArray(rawInput.tasks)
      ? rawInput.tasks
      : null;

  if (!tasks || tasks.length === 0) {
    return {
      valid: false,
      errors: [{ code: 'EMPTY_PLAN', message: 'Plan must be a non-empty array or { tasks: [...] } object' }],
      warnings: [],
      creationOrder: [],
      stats: { totalTasks: 0, rootTasks: 0, dependentTasks: 0, totalSubtasks: 0, keySubtasks: 0 },
    };
  }

  const refSet = new Set();
  const requestIds = new Set();
  const taskKeys = [];
  const directedDeps = new Map();
  let totalSubtasks = 0;
  let keySubtasks = 0;
  let dependentTaskCount = 0;

  // First pass: identify refs & basic field validation
  const normalizedTasks = tasks.map((t, idx) => {
    const fallbackKey = `task_${idx + 1}`;
    const ref = typeof t?.ref === 'string' && t.ref.trim() ? t.ref.trim() : fallbackKey;
    if (refSet.has(ref)) {
      errors.push({ code: 'DUPLICATE_REF', task: ref, message: `Duplicate task ref "${ref}"` });
    }
    refSet.add(ref);
    taskKeys.push(ref);
    directedDeps.set(ref, []);
    return { task: t, ref, idx };
  });

  for (const { task, ref } of normalizedTasks) {
    if (!task || typeof task !== 'object') {
      errors.push({ code: 'INVALID_TASK', task: ref, message: 'Task entry must be an object' });
      continue;
    }

    const title = typeof task.title === 'string' ? task.title.trim() : '';
    if (!title) {
      errors.push({ code: 'MISSING_TITLE', task: ref, message: 'title (non-empty string) is required' });
    } else if (title.length > LIMITS.MAX_TITLE_CHARS) {
      errors.push({ code: 'TITLE_TOO_LONG', task: ref, message: `title exceeds ${LIMITS.MAX_TITLE_CHARS} chars (${title.length})` });
    }

    const prompt = typeof task.prompt === 'string' ? task.prompt.trim() : '';
    if (!prompt) {
      errors.push({ code: 'MISSING_PROMPT', task: ref, message: 'prompt (non-empty string) is required' });
    } else {
      const promptBytes = Buffer.byteLength(prompt, 'utf8');
      if (promptBytes > LIMITS.MAX_PROMPT_BYTES) {
        errors.push({ code: 'PROMPT_TOO_LARGE', task: ref, message: `prompt exceeds ${LIMITS.MAX_PROMPT_BYTES} bytes (${promptBytes})` });
      }
      if (ROBOTIC_PROMPT_RE.test(prompt)) {
        errors.push({
          code: 'ROBOTIC_PROMPT_LANGUAGE',
          task: ref,
          message: 'prompt contains automated-scheduler phrasing; rewrite as natural human task input',
        });
      }
    }

    if (typeof task.description === 'string' && Buffer.byteLength(task.description, 'utf8') > LIMITS.MAX_DESCRIPTION_BYTES) {
      errors.push({ code: 'DESCRIPTION_TOO_LARGE', task: ref, message: `description exceeds ${LIMITS.MAX_DESCRIPTION_BYTES} bytes` });
    }

    if (task.priority !== undefined && !VALID_PRIORITIES.has(String(task.priority).toLowerCase())) {
      errors.push({ code: 'INVALID_PRIORITY', task: ref, message: `priority "${task.priority}" must be low|med|high|critical` });
    }
    if (task.targetRuntime !== undefined && !VALID_TARGET_RUNTIMES.has(String(task.targetRuntime).toLowerCase())) {
      errors.push({ code: 'INVALID_RUNTIME', task: ref, message: `targetRuntime "${task.targetRuntime}" is invalid` });
    }
    if (task.geminiMode !== undefined && !VALID_GEMINI_MODES.has(String(task.geminiMode).toLowerCase())) {
      errors.push({ code: 'INVALID_MODE', task: ref, message: `geminiMode "${task.geminiMode}" must be task|chat` });
    }

    if (task.requestId !== undefined) {
      const rid = String(task.requestId).trim();
      if (rid.length > LIMITS.MAX_REQUEST_ID_CHARS) {
        errors.push({ code: 'REQUEST_ID_TOO_LONG', task: ref, message: `requestId exceeds ${LIMITS.MAX_REQUEST_ID_CHARS} chars` });
      } else if (rid) {
        if (requestIds.has(rid)) {
          errors.push({ code: 'DUPLICATE_REQUEST_ID', task: ref, message: `Duplicate requestId "${rid}"` });
        }
        requestIds.add(rid);
      }
    }

    if (Array.isArray(task.tags)) {
      if (task.tags.length > LIMITS.MAX_TAGS) {
        errors.push({ code: 'TOO_MANY_TAGS', task: ref, message: `tags exceeds ${LIMITS.MAX_TAGS} items` });
      }
      for (const tag of task.tags) {
        if (typeof tag === 'string' && tag.length > LIMITS.MAX_TAG_CHARS) {
          errors.push({ code: 'TAG_TOO_LONG', task: ref, message: `tag "${tag}" exceeds ${LIMITS.MAX_TAG_CHARS} chars` });
        }
      }
    }

    // Cross-task dependencies
    const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
    if (deps.length > LIMITS.MAX_DEPS) {
      errors.push({ code: 'TOO_MANY_DEPS', task: ref, message: `dependsOn exceeds ${LIMITS.MAX_DEPS} entries` });
    }
    let hasBlockingLocalOrExtDep = false;
    for (const rawDep of deps) {
      const depObj = typeof rawDep === 'string' ? { taskId: rawDep, kind: 'depends-on' } : rawDep;
      if (!depObj || typeof depObj !== 'object') {
        errors.push({ code: 'INVALID_DEP', task: ref, message: `Invalid dependsOn entry: ${JSON.stringify(rawDep)}` });
        continue;
      }
      const target = typeof depObj.taskId === 'string' ? depObj.taskId.trim() : '';
      const kind = depObj.kind ? String(depObj.kind).trim().toLowerCase() : 'depends-on';
      if (!target) {
        errors.push({ code: 'INVALID_DEP', task: ref, message: 'dependsOn entry missing taskId' });
        continue;
      }
      if (!VALID_DEP_KINDS.has(kind)) {
        errors.push({ code: 'INVALID_DEP_KIND', task: ref, message: `Invalid dependency kind "${kind}"` });
      }
      if (depObj.requiredStatus !== undefined && !VALID_REQ_STATUS.has(String(depObj.requiredStatus).trim().toLowerCase())) {
        errors.push({ code: 'INVALID_REQUIRED_STATUS', task: ref, message: `Invalid requiredStatus "${depObj.requiredStatus}"` });
      }
      if (target === ref) {
        errors.push({ code: 'SELF_DEPENDENCY', task: ref, message: `Task "${ref}" cannot depend on itself` });
        continue;
      }
      const isLocal = refSet.has(target);
      const isExisting = EXISTING_GT_ID_RE.test(target);
      if (!isLocal && !isExisting) {
        errors.push({
          code: 'DEPENDENCY_NOT_FOUND',
          task: ref,
          message: `dependsOn target "${target}" is neither a local task ref nor an existing gt_... ID`,
        });
        continue;
      }
      if (kind === 'depends-on') hasBlockingLocalOrExtDep = true;
      if (isLocal && (kind === 'depends-on' || kind === 'soft-depends-on')) {
        directedDeps.get(ref).push(target);
      }
    }
    if (hasBlockingLocalOrExtDep) dependentTaskCount++;

    // Intra-task subtasks
    const subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
    if (subtasks.length === 0) {
      warnings.push({
        code: 'NO_SUBTASKS',
        task: ref,
        message: `Task "${ref}" has no subtasks — consider adding enforced deliverables (or rely on AI self-decomposition after claim)`,
      });
    } else if (subtasks.length > LIMITS.MAX_SUBTASKS) {
      errors.push({ code: 'TOO_MANY_SUBTASKS', task: ref, message: `subtasks exceeds ${LIMITS.MAX_SUBTASKS} items (${subtasks.length})` });
    } else {
      const subIds = [];
      const subIdSet = new Set();
      const subAdj = new Map();
      let taskKeyCount = 0;

      subtasks.forEach((rawSt, sIdx) => {
        const st = typeof rawSt === 'string' ? { title: rawSt } : rawSt;
        const sid = typeof st?.id === 'string' && st.id.trim() ? st.id.trim() : `st_${sIdx + 1}`;
        if (subIdSet.has(sid)) {
          errors.push({ code: 'DUPLICATE_SUBTASK_ID', task: ref, message: `Duplicate subtask id "${sid}" in "${ref}"` });
        }
        subIdSet.add(sid);
        subIds.push(sid);
        subAdj.set(sid, []);
        totalSubtasks++;

        const stTitle = typeof st?.title === 'string' ? st.title.trim() : '';
        if (!stTitle) {
          errors.push({ code: 'MISSING_SUBTASK_TITLE', task: ref, message: `Subtask "${sid}" missing title` });
        } else if (stTitle.length > LIMITS.MAX_SUBTASK_TITLE_CHARS) {
          errors.push({ code: 'SUBTASK_TITLE_TOO_LONG', task: ref, message: `Subtask "${sid}" title exceeds ${LIMITS.MAX_SUBTASK_TITLE_CHARS} chars` });
        }
        if (typeof st?.acceptance === 'string' && st.acceptance.length > LIMITS.MAX_SUBTASK_ACCEPTANCE_CHARS) {
          errors.push({ code: 'SUBTASK_ACCEPTANCE_TOO_LONG', task: ref, message: `Subtask "${sid}" acceptance exceeds ${LIMITS.MAX_SUBTASK_ACCEPTANCE_CHARS} chars` });
        }
        if (st?.key === true) {
          taskKeyCount++;
          keySubtasks++;
        }
      });

      subtasks.forEach((rawSt, sIdx) => {
        if (!rawSt || typeof rawSt !== 'object') return;
        const sid = typeof rawSt.id === 'string' && rawSt.id.trim() ? rawSt.id.trim() : `st_${sIdx + 1}`;
        const stDeps = Array.isArray(rawSt.dependsOn) ? rawSt.dependsOn : [];
        for (const d of stDeps) {
          const depId = String(d).trim();
          if (depId === sid) {
            errors.push({ code: 'SUBTASK_SELF_DEPENDENCY', task: ref, message: `Subtask "${sid}" in "${ref}" depends on itself` });
          } else if (!subIdSet.has(depId)) {
            errors.push({ code: 'SUBTASK_DEPENDENCY_NOT_FOUND', task: ref, message: `Subtask "${sid}" in "${ref}" references unknown subtask "${depId}"` });
          } else {
            subAdj.get(sid).push(depId);
          }
        }
      });

      const subTopo = detectCyclesAndOrder(subIds, subAdj);
      if (subTopo.cycleNodes.length > 0) {
        errors.push({
          code: 'SUBTASK_CYCLE_DETECTED',
          task: ref,
          message: `Subtask dependency cycle in "${ref}": ${subTopo.cycleNodes.join(', ')}`,
        });
      }

      if (subtasks.length >= 2 && taskKeyCount === 0) {
        warnings.push({
          code: 'NO_KEY_SUBTASK',
          task: ref,
          message: `Task "${ref}" has ${subtasks.length} subtasks and none marked key: true`,
        });
      }
    }
  }

  // Cross-task cycle check & creation order
  const topo = detectCyclesAndOrder(taskKeys, directedDeps);
  if (topo.cycleNodes.length > 0) {
    errors.push({
      code: 'CYCLE_DETECTED',
      message: `Cross-task dependency cycle detected involving: ${topo.cycleNodes.join(', ')}`,
    });
  }

  const rootTasks = taskKeys.length - dependentTaskCount;
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    creationOrder: topo.order,
    stats: {
      totalTasks: taskKeys.length,
      rootTasks,
      dependentTasks: dependentTaskCount,
      totalSubtasks,
      keySubtasks,
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  let raw;
  try {
    const text = readInput(args);
    raw = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (asJson) {
      process.stdout.write(JSON.stringify({ valid: false, errors: [{ code: 'INPUT_ERROR', message: msg }], warnings: [], creationOrder: [] }, null, 2) + '\n');
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }

  const res = validateTaskPlan(raw);
  if (asJson) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    console.log(`Task Plan Validation: ${res.valid ? 'VALID' : 'INVALID'}`);
    console.log(
      `  Tasks: ${res.stats.totalTasks} (${res.stats.rootTasks} root ready, ${res.stats.dependentTasks} dependent blocked) | Subtasks: ${res.stats.totalSubtasks} (${res.stats.keySubtasks} key)`,
    );
    if (res.creationOrder.length > 0) {
      console.log(`  Creation order: ${res.creationOrder.join(' -> ')}`);
    }
    for (const e of res.errors) {
      console.error(`  ERROR [${e.code}]${e.task ? ` (${e.task})` : ''}: ${e.message}`);
    }
    for (const w of res.warnings) {
      console.warn(`  WARN  [${w.code}]${w.task ? ` (${w.task})` : ''}: ${w.message}`);
    }
  }
  process.exit(res.valid ? 0 : 1);
}

main();
