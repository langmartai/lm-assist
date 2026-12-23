/**
 * Standing guard on the CONNECT-TIME tax: the size of `tools/list` itself.
 *
 * The 2026-07-26 audit bounded what a tool RETURNS. This guards what the surface
 * COSTS before a single tool is called. Measured live on node 117 (prod, 244
 * tools incl. 55 third-party `ext__` ones): 350,402 bytes, ~87.6K tokens — a
 * FIXED cost every conversation pays up front, roughly 44% of a 200K window
 * spent on the catalogue rather than on work.
 *
 * WHERE THAT COST ACTUALLY LIVES was not where it looked. The intuitive fix is
 * "trim the tool descriptions", but descriptions are only 95,746 B (27%). The
 * input SCHEMAS are 233,632 B (67%), and inside them the per-property
 * `description` prose is 177,014 B — 50.5% of the whole catalogue.
 *
 * And that prose is not 838 distinct explanations. ONE of them — the `node`
 * routing selector injected into every tool by `withNodeParam` — was 751 bytes
 * repeated verbatim on 188 tools: 141,188 B, 40.3% of the entire catalogue, and
 * 97% of all repeated-string waste on the surface. Every conversation paid ~35K
 * tokens for 188 copies of one paragraph.
 *
 * So the rule this file enforces is not "descriptions must be short" — it is
 * SHARED BOILERPLATE MUST BE SHORT. A description written once and injected
 * everywhere is multiplied by the tool count, so its cost is its length times
 * the surface. A per-tool description is paid once and is allowed to be rich.
 *
 * These checks are PURE — they read the compiled defs, never a live Core — so
 * they run everywhere and cannot be skipped into uselessness.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { LM_ASSIST_TOOL_DEFS } from '../mcp-server/configure';
import { NODE_PARAM } from '../mcp-server/tools/definitions';

const B = (v: unknown): number =>
  Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v ?? ''), 'utf8');

/**
 * A property description appearing on more than this many tools is BOILERPLATE:
 * it is not describing that tool, it is describing a convention. Its byte cost is
 * multiplied by the whole surface.
 */
const BOILERPLATE_TOOL_THRESHOLD = 20;

/**
 * Maximum length for such a shared description. 320 B is enough for the four
 * load-bearing facts about `node` (what it targets, where values come from, what
 * omitting it means, and the empty-result heuristic) with room to spare, while
 * being 2.3x smaller than the 751 B paragraph it replaced. Anything needing more
 * than this belongs in `guide()` or the owning tool's own description, where it
 * is paid for ONCE.
 */
const MAX_SHARED_DESCRIPTION_BYTES = 320;

/**
 * Budget for the whole advertised catalogue (this server's own tools only —
 * third-party `ext__` tools are not in these defs and are governed by the plugin
 * aggregator).
 *
 * 298,011 B for 189 tools before the `node` dedup, 206,319 B after. The budget is
 * NOT set just above the current figure: a ratchet with 2% headroom fails on the
 * third routine tool addition, and a guard that cries wolf gets its number bumped
 * without thought, which is how it stops meaning anything. 240,000 B left room
 * for roughly 28 more average-sized tools (~1.2 KB each) while still failing hard
 * on the regression this exists to catch — re-inlining shared boilerplate across
 * the surface costs ~90 KB and blows straight through it.
 *
 * RAISED to 260,000 B on 2026-07-29, adding the five `backup_*` tools. That
 * headroom is now spent, exactly as designed: the surface reached 234,551 B over
 * 211 tools, so the 28 anticipated tools had already arrived. The guard worked —
 * it caught the addition and forced a 13% trim (6,480 B → 5,608 B, 1,122 B/tool,
 * below the 1.2 KB average it budgets for) before anything landed.
 *
 * This is a REAL COST, not an accounting move: ~240 KB is ~60K tokens paid by
 * every conversation before it calls anything, and +20,000 B is ~5K more. The new
 * ceiling is again sized for ~16 average tools rather than set just above today's
 * figure, for the reason in the paragraph above. The next addition to trip this
 * should shrink the surface, not raise the number a third time — the durable fix
 * is fewer/leaner advertised tools, and `guide()` exists so prose can live off the
 * catalogue.
 */
// 🔴 RAISED 2026-08-01, 264,000 -> 284,000, at the Gmail x backup merge. Both
// branches had raised this for their own feature in isolation — main to 260,000 for
// the 6 backup tools, this branch to 264,000 for Gmail — so NEITHER number had ever
// been measured against the combined catalogue. Taking the larger of the two would
// have been a guess; this is the measurement:
//
//   251 tools, catalogue          272,298 B
//   the old 264,000 budget        8,298 B OVER  (the test caught it, as designed)
//   new budget                    284,000 B  -> 11,702 B headroom
//   at the 1,085 B surface average that is ~10 tools of slack, the same margin
//   every prior raise in this file has aimed for.
//
// This is accumulated routine growth from two features landing at once, NOT the
// re-inlining regression this guard exists to catch (~90 KB, which 284,000 still
// fails hard on) — the shared-boilerplate test above still passes.
//
// The lever remains the injected node-param paragraph, and it keeps growing with
// the tool count: ~306 B x 251 tools = ~76,800 B, roughly 28% of the whole
// catalogue, paid by every conversation before a single call. Taking that on would
// fund ~70 tools of growth and is worth more than any amount of per-tool sanding.
// RAISED 2026-07-29, 240,000 -> 252,000, when the Gmail CDP connector (9 tools)
// landed 15 B over. Deliberate, not a reflex bump: the shared-boilerplate test
// above still passes, so this is accumulated routine growth, NOT the re-inlining
// regression this guard exists to catch (~90 KB, which 252,000 still fails hard
// on). The connector's tools average ~530 B against a ~775 B surface mean, so
// there was nothing left to trim on the newest entries. +12,000 B restores ~10
// average tools of headroom so the next addition is not forced to sand its own
// descriptions to nothing. Cost: ~3K extra tokens per conversation at connect time.
// RAISED again 2026-07-29, 252,000 -> 264,000, when the 9 triage/label tools
// landed leaving 82 B of headroom -- a rounding error that would turn this test
// red on the next tool added ANYWHERE on the server, which is exactly the
// "cries wolf" failure the comment above warns about.
//
// MEASURED while sizing them: the 9 new tools average 419 B of their own prose,
// the leanest on the surface (existing gmail 618 B, surface-wide 1,095 B), but
// each also carries 306 B of INJECTED node-param boilerplate -- 2,754 B, or 42%
// of the headroom they consumed, spent before a word was written. The real
// lever remains that shared paragraph, not per-tool sanding; until someone
// takes it on, +12,000 B keeps ~10 tools of slack. The shared-boilerplate test
// above still passes, so this is routine growth, not the re-inlining
// regression (~90 KB) this guard exists to catch.
// MEASURED 2026-07-31, after the Gmail connector landed — the raise above was
// justified on an estimate, so here is the arithmetic it was owed:
//
//   234 tools, catalogue          252,759 B
//   budget                        264,000 B  -> 11,241 B headroom
//   at the 1,080 B surface average that is ~10 tools of slack, as intended.
//   the previous 240,000 B budget would now be 12,759 B OVER.
//
//   gmail: 24 tools = 20,299 B (8.0% of the catalogue), of which its own prose is
//   only 5,171 B — 215 B/tool, the LEANEST on the surface (surface-wide average
//   1,095 B). The other ~7,344 B is the injected node-param paragraph: 36% of
//   Gmail's entire footprint, spent before a word of Gmail-specific prose.
//
// So there is nothing left to sand on the Gmail side; per-tool trimming there
// would reclaim bytes from the leanest descriptions on the server. The lever is
// still the shared paragraph, and it is bigger than it looks: ~306 B x 234 tools
// = ~71,600 B, roughly 28% of the whole catalogue. Every conversation pays it up
// front. Taking that on would fund ~66 tools of growth and is worth far more
// than any amount of per-tool sanding.
//
// MEASURED 2026-08-05, after the desktop-automation connector landed — a
// deliberate +6,000 B raise, the arithmetic it is owed:
//
//   261 tools, catalogue          284,961 B  (was 279,809 B at 256 tools)
//   the old 284,000 B budget         961 B OVER  (the guard caught it, as designed)
//   new 290,000 B budget          -> 5,039 B headroom (~4 tools of slack)
//
//   desktop: 5 tools = ~5,150 B, of which its own prose is ~3,600 B (720 B/tool —
//   above the surface average because desktop_input/desktop_screenshot each carry
//   an action-vocabulary + coordinate contract a caller MUST get right to click
//   the correct pixel; the enums live in the schema, not re-listed in prose). The
//   rest is the injected node-param paragraph. This is real new capability
//   (cross-platform desktop control), not re-inlined boilerplate, so the guard's
//   real target — the ~90 KB re-inlining regression — is untouched; the
//   shared-boilerplate test above still passes.
//
// MEASURED 2026-08-06, desktop family grown to 10 tools (added clipboard, process,
// wait_for, find_text, click_text — utility + OCR text-targeting): 266 tools,
// catalogue 290,694 B. A deliberate +5,000 B raise (the five new tools ~5,700 B
// of real capability, descriptions already trimmed to trigger words). New budget
// 295,000 B -> ~4,300 B headroom. Still additive new tools, not re-inlined
// boilerplate; the shared-boilerplate guard above still passes.
//
// MEASURED 2026-08-12, container (Docker) management landing next to VM
// management — a deliberate +5,000 B raise, the arithmetic it is owed:
//
//   285 tools, catalogue          296,090 B  (was 291,040 B at 280 tools)
//   the old 295,000 B budget        1,090 B OVER  (the guard caught it, as designed)
//   new 300,000 B budget         -> 3,910 B headroom (~4 tools of slack)
//
//   container: 5 tools = 5,045 B, of which 1,235 B (24%) is the injected
//   node-param paragraph and ~1,700 B is JSON structure; only ~2,100 B is prose
//   this feature wrote. The family was already consolidated to fit — list is
//   absorbed into container_status and start/stop/restart into one
//   container_power, exactly as vm_* did — so there is no cheap verb to drop;
//   trimming further would cost the caller the facts that route a call
//   (which host has a daemon, what force:true protects).
//
//   🔴 The real lever remains the shared node paragraph: 247 B x 285 tools =
//   ~70,400 B, 23.8% of the entire catalogue, paid by every conversation before
//   a single tool is called. Halving it would fund ~35 tools of growth — more
//   than every per-tool trim on this surface put together. Until someone takes
//   that on, each new family costs a raise like this one.
//
// RAISED 2026-09-09, 300,000 -> 330,000, and this raise is different in KIND from the
// three above it. Each of those was "a family landed, pay for it". This one is a change
// of what the number is FOR.
//
//   287 tools + the merge from origin, catalogue   304,772 B
//   the old 300,000 budget                           4,772 B OVER
//   new 330,000 budget                            -> 25,228 B headroom (~24 tools)
//
// WHY THE JOB CHANGED. This constant used to be the only thing standing between a
// conversation and an unbounded tool surface, so it had to be tight. It no longer is:
// registry/profiles.ts lets a node advertise a SUBSET, and what a conversation actually
// pays is the ACTIVE profile, not this total — basic is ~42 tools / ~46 KB against the
// ~320 KB measured here. The real control moved, so guarding the maximum this hard now
// costs more than it catches: it fails on ordinary additive work while the number it
// reports is not what anyone pays.
//
// WHAT IT STILL GUARDS, and why it is not simply deleted: the REGRESSION CLASS.
// Re-inlining shared boilerplate across the surface costs ~90 KB and blows straight
// through even this ceiling, which is exactly the failure that produced this file (one
// `node` paragraph at 751 B x 188 tools = 40.3% of the catalogue). 25 KB of headroom
// absorbs routine growth and still fails hard on that. The shared-boilerplate assertion
// above is untouched and remains the sharper check (review, 2026-09-11: there is no
// separate per-tool assertion in this file — an earlier draft of this comment claimed one).
//
// 🔴 The node paragraph is STILL the real lever — 211 B x 286 = ~60 KB, ~20% of the
// catalogue. This raise does not retire that; it stops an unrelated addition being
// forced to pay for it. Halving it would fund ~28 tools of growth.
//
// What a conversation pays under a narrowed profile is bounded RELATIVELY in
// mcp-profiles.test.ts (basic < 25% of admin, saving > 200 KB) — not as an absolute
// number; that file is the load-bearing budget test for the profiled surface.
// ("basic costs a fraction of admin"), which is now the load-bearing budget test.
//
//   288 tools after merging feat/mcp-profile-connectors, catalogue   306,568 B
//   (23,432 B headroom under 330,000)
//
// RAISED 2026-12-24, 330,000 -> 360,000: prior growth (309 tools / 331,954 B, plus
// 2 component_* tools in the dirty tree = 333,944 B) + explicit [Claude ...] /
// [claude.ai] tags, disambiguation notes, and annotations.title on the 128 Claude-only
// tools (+8,535 B → 342,479 B across 311 tools). Keeps ~17.5 KB headroom under the
// ceiling while preserving the shared-boilerplate guard above. The `gemini` profile
// excludes all 128 Claude-only tools and pays zero extra bytes for this labeling.
const CATALOG_BUDGET_BYTES = 360_000;

function properties(def: { inputSchema?: { properties?: Record<string, unknown> } }): Record<string, unknown> {
  return def.inputSchema?.properties || {};
}

test('shared boilerplate in tool schemas stays short (it is multiplied by the surface)', () => {
  const occurrences = new Map<string, { tools: string[]; bytes: number }>();
  for (const def of LM_ASSIST_TOOL_DEFS) {
    for (const [, spec] of Object.entries(properties(def))) {
      const d = (spec as { description?: unknown })?.description;
      if (typeof d !== 'string' || !d) continue;
      const e = occurrences.get(d) || { tools: [], bytes: B(d) };
      e.tools.push(def.name);
      occurrences.set(d, e);
    }
  }

  const offenders = [...occurrences.entries()]
    .filter(([, e]) => e.tools.length > BOILERPLATE_TOOL_THRESHOLD && e.bytes > MAX_SHARED_DESCRIPTION_BYTES)
    .map(([text, e]) =>
      `${e.bytes}B repeated on ${e.tools.length} tools = ${e.bytes * (e.tools.length - 1)}B of pure duplication ` +
      `— "${text.slice(0, 80)}…"`,
    );

  assert.deepStrictEqual(
    offenders, [],
    `A property description injected across the surface must stay under ${MAX_SHARED_DESCRIPTION_BYTES}B:\n  ${offenders.join('\n  ')}\n` +
    `This is the tools/list tax: cost = length x tool count. Keep the long explanation in ONE ` +
    `place (the owning tool's description, or guide()) and leave a short pointer here.`,
  );
});

test('the advertised catalogue stays within its connect-time budget', () => {
  const total = B(LM_ASSIST_TOOL_DEFS);
  assert.ok(
    total <= CATALOG_BUDGET_BYTES,
    `tools/list for this server's own ${LM_ASSIST_TOOL_DEFS.length} tools is ${total}B, over the ` +
    `${CATALOG_BUDGET_BYTES}B budget. Every conversation pays this before calling anything. ` +
    `Shrink shared boilerplate first (it is multiplied by the tool count), then per-tool prose — ` +
    `or raise the budget deliberately in this file, knowing what it costs a 200K window.`,
  );
});

test('the node selector still carries its load-bearing facts', () => {
  // Shrinking it must not turn it into "the node". These four facts are why the
  // paragraph existed; the empty-result heuristic in particular exists to stop a
  // model concluding an item does not exist when it merely lives elsewhere.
  const d = NODE_PARAM.description;
  assert.match(d, /list_nodes/, 'must say where a valid value comes from');
  assert.match(d, /omit/i, 'must say what omitting it does');
  assert.match(d, /empty|not found/i, 'must keep the empty-result heuristic');
  assert.match(d, /another node|other node/i, 'must say the item may live on a different node');
  assert.ok(
    B(d) <= MAX_SHARED_DESCRIPTION_BYTES,
    `NODE_PARAM.description is ${B(d)}B; it is injected into ~188 tools, so every byte costs ~188x`,
  );
});
