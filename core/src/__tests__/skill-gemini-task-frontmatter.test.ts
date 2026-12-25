import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

function findRepoRoot(): string {
  // From core/dist-test/__tests__ or core/src/__tests__ -> repoRoot
  return path.resolve(__dirname, '..', '..', '..');
}

function parseFrontmatter(md: string): Record<string, string> {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(m, 'SKILL.md must start with YAML frontmatter');
  const out: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  let currentKey = '';
  for (const line of lines) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kv) {
      currentKey = kv[1];
      out[currentKey] = kv[2].replace(/^>-\s*$/, '').trim();
    } else if (currentKey && /^\s+/.test(line)) {
      out[currentKey] = `${out[currentKey]} ${line.trim()}`.trim();
    }
  }
  return out;
}

test('gemini-task skills have valid frontmatter, existing relative links, and .agents/skills.json', () => {
  const root = findRepoRoot();
  const skillsCfgPath = path.join(root, '.agents', 'skills.json');
  const skillsCfg = JSON.parse(fs.readFileSync(skillsCfgPath, 'utf8'));
  assert.ok(Array.isArray(skillsCfg.entries));
  assert.ok(skillsCfg.entries.some((e: { path?: string }) => e.path === 'skills'));

  const expected = ['gemini-task-decompose', 'gemini-task-orchestrate'];
  for (const name of expected) {
    const dir = path.join(root, 'skills', name);
    const skillMd = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const fm = parseFrontmatter(skillMd);
    assert.equal(fm.name, name);
    assert.ok(fm.description.length > 40, `${name} description should explain when to trigger`);

    // Check every relative markdown link ./references/... or ./scripts/... resolves to a file
    const linkMatches = skillMd.matchAll(/\]\((\.\/[^)]+)\)/g);
    let linkCount = 0;
    for (const match of linkMatches) {
      linkCount++;
      const target = path.join(dir, match[1]);
      assert.ok(fs.existsSync(target), `Broken relative link in ${name}/SKILL.md: ${match[1]}`);
    }
    assert.ok(linkCount >= 2, `${name}/SKILL.md should link its reference and script`);
  }
});
