/** Code-derived Gemini content catalog — the EXHAUSTIVE enumeration of every
 *  editable content unit the Gemini MCP onboarding surface serves:
 *
 *    content.overview        — auto-generated Mermaid content map of all Gemini units
 *    bootstrap.header        — Gemini bootstrap preamble
 *    bootstrap.instructions  — Gemini MCP initialize instructions body
 *    guide.index             — Gemini guide index preamble
 *    guide.<topic>           — one per GEMINI_GUIDES topic (including `speaking`)
 *
 *  Derived directly from `gemini-guide.ts`, so adding/removing a topic auto-extends
 *  or shrinks the catalog — pinned by `gemini-content-catalog.test.ts`. */
import {
  GEMINI_BLURBS,
  GEMINI_BOOTSTRAP_HEADER,
  GEMINI_BOOTSTRAP_ORDER,
  GEMINI_GUIDES,
  GEMINI_INDEX_PREAMBLE_DEFAULT,
  GEMINI_INSTRUCTIONS_BODY,
} from '../tools/gemini-guide';
import { CONTENT_GROUP_ORDER, type ContentGroup, type ContentUnit } from './content-catalog';

export const GEMINI_CONTENT_GROUP_ORDER: readonly ContentGroup[] = CONTENT_GROUP_ORDER;

function buildGeminiOverviewBody(): string {
  const topics = Object.keys(GEMINI_GUIDES);
  const inBootstrap = GEMINI_BOOTSTRAP_ORDER.filter((t) => topics.includes(t));
  const guideOnly = topics.filter((t) => !inBootstrap.includes(t));
  const chip = (id: string) => `[\`${id}\`](#doc:${id})`;
  const nid = (t: string) => 'n_' + t.replace(/[^a-zA-Z0-9]/g, '_');

  const mer: string[] = ['flowchart TD'];
  mer.push('  CALLER["Gemini / Antigravity session (profile: gemini)"] --> INIT["MCP initialize instructions"]');
  mer.push('  CALLER --> BT["bootstrap() tool (call once)"]');
  mer.push('  CALLER --> GT["guide(topic=...) tool"]');
  mer.push('  INIT --> BI["bootstrap.instructions"]');
  mer.push('  BT --> BH["bootstrap.header"]');
  mer.push('  GT --> GI["guide.index (preamble + generated topic list)"]');
  mer.push('  subgraph SHIP["§bootstrap sections — ship order, every Gemini session"]');
  mer.push('    direction TB');
  let prev = '';
  for (const t of inBootstrap) {
    mer.push(`    ${nid(t)}["guide.${t}"]`);
    if (prev) mer.push(`    ${prev} --> ${nid(t)}`);
    prev = nid(t);
  }
  mer.push('  end');
  mer.push('  BH --> SHIP');
  if (guideOnly.length > 0) {
    mer.push('  subgraph ONDEMAND["guide-only topics — served on request"]');
    mer.push('    direction TB');
    for (const t of guideOnly) mer.push(`    ${nid(t)}["guide.${t}"]`);
    mer.push('  end');
    mer.push('  GI --> ONDEMAND');
  }
  mer.push('  GT -.->|"same topics"| SHIP');
  mer.push('  PAGE["/gemini-playbooks page"] -->|"override any unit"| REG["fleet gemini-content-registry (rev history + rollback)"]');
  mer.push('  REG -->|"override ?? code default, LIVE (no restart)"| INIT & BT & GT');

  const lines: string[] = [
    '# Gemini Playbooks — content map',
    '',
    'The complete library served to the `gemini` MCP profile (Gemini Web, Gemini CLI, Gemini Desktop, and Antigravity). `initialize` delivers `bootstrap.instructions`; `bootstrap()` ships `bootstrap.header` plus the `§bootstrap` sections below in order; `guide(topic=...)` serves any single topic on demand. Every unit is fleet-editable live without a code deploy, completely separate from Claude\'s `/assist-content` playbooks.',
    '',
    '```mermaid',
    ...mer,
    '```',
    '',
    '## Every unit (click to open)',
    `- ${chip('bootstrap.header')} — Gemini bootstrap preamble`,
    `- ${chip('bootstrap.instructions')} — Gemini MCP initialize instructions`,
    `- ${chip('guide.index')} — Gemini guide index preamble`,
    ...inBootstrap.map((t) => `- ${chip(`guide.${t}`)} — ${GEMINI_BLURBS[t] ?? `Guide: ${t}`} *(§bootstrap)*`),
    ...guideOnly.map((t) => `- ${chip(`guide.${t}`)} — ${GEMINI_BLURBS[t] ?? `Guide: ${t}`}`),
    '',
  ];
  return lines.join('\n');
}

let _catalog: Map<string, ContentUnit> | null = null;

export function getGeminiContentCatalog(): ReadonlyMap<string, ContentUnit> {
  if (_catalog) return _catalog;
  const m = new Map<string, ContentUnit>();
  const bootstrapSections = new Set(GEMINI_BOOTSTRAP_ORDER);
  m.set('content.overview', {
    id: 'content.overview',
    group: 'overview',
    key: 'overview',
    title: 'Gemini Playbooks map — the whole Gemini/Antigravity library',
    hasBlurb: false,
    defaultBody: buildGeminiOverviewBody(),
    defaultBlurb: null,
    renderedIn: [],
  });
  m.set('bootstrap.header', {
    id: 'bootstrap.header',
    group: 'bootstrap',
    key: 'header',
    title: 'Gemini bootstrap preamble',
    hasBlurb: false,
    defaultBody: GEMINI_BOOTSTRAP_HEADER,
    defaultBlurb: null,
    renderedIn: ['bootstrap'],
  });
  m.set('bootstrap.instructions', {
    id: 'bootstrap.instructions',
    group: 'bootstrap',
    key: 'instructions',
    title: 'Gemini MCP initialize instructions',
    hasBlurb: false,
    defaultBody: GEMINI_INSTRUCTIONS_BODY,
    defaultBlurb: null,
    renderedIn: ['bootstrap'],
  });
  m.set('guide.index', {
    id: 'guide.index',
    group: 'guide',
    key: 'index',
    title: 'Gemini guide index preamble',
    hasBlurb: false,
    defaultBody: GEMINI_INDEX_PREAMBLE_DEFAULT,
    defaultBlurb: null,
    renderedIn: ['guide'],
  });
  for (const [topic, body] of Object.entries(GEMINI_GUIDES)) {
    m.set(`guide.${topic}`, {
      id: `guide.${topic}`,
      group: 'guide',
      key: topic,
      title: `Guide: ${topic}`,
      hasBlurb: topic in GEMINI_BLURBS,
      defaultBody: body,
      defaultBlurb: GEMINI_BLURBS[topic] ?? null,
      renderedIn: bootstrapSections.has(topic) ? ['guide', 'bootstrap'] : ['guide'],
    });
  }
  _catalog = m;
  return m;
}
