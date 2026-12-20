import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

test('activateAntigravityMcp and activateGeminiCliMcp default to gemini profile and respect overrides', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-ide-default-home-'));
  const tmpAppData = path.join(tmpHome, 'AppData', 'Roaming');
  const tmpDataDir = path.join(tmpHome, '.lm-assist');
  fs.mkdirSync(tmpAppData, { recursive: true });
  fs.mkdirSync(tmpDataDir, { recursive: true });

  const prevUserProfile = process.env.USERPROFILE;
  const prevHome = process.env.HOME;
  const prevAppData = process.env.APPDATA;
  const prevDataDir = process.env.LM_ASSIST_DATA_DIR;

  process.env.USERPROFILE = tmpHome;
  process.env.HOME = tmpHome;
  process.env.APPDATA = tmpAppData;
  process.env.LM_ASSIST_DATA_DIR = tmpDataDir;

  try {
    const { activateAntigravityMcp, activateGeminiCliMcp } =
      require('../routes/core/claude-code.routes') as typeof import('../routes/core/claude-code.routes');

    const agyRes = activateAntigravityMcp({ mode: 'stdio' });
    assert.equal(agyRes.success, true, agyRes.error);
    assert.equal(agyRes.data.servers.stdio.env.LM_MCP_PROFILE, 'gemini');

    const agyOverride = activateAntigravityMcp({ mode: 'stdio', profile: 'basic' });
    assert.equal(agyOverride.success, true, agyOverride.error);
    assert.equal(agyOverride.data.servers.stdio.env.LM_MCP_PROFILE, 'basic');

    const gemRes = activateGeminiCliMcp({ mode: 'stdio' });
    assert.equal(gemRes.success, true, gemRes.error);
    assert.equal(gemRes.data.servers.stdio.env.LM_MCP_PROFILE, 'gemini');

    const gemOverride = activateGeminiCliMcp({ mode: 'stdio', profile: 'extended' });
    assert.equal(gemOverride.success, true, gemOverride.error);
    assert.equal(gemOverride.data.servers.stdio.env.LM_MCP_PROFILE, 'extended');
  } finally {
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = prevAppData;
    if (prevDataDir === undefined) delete process.env.LM_ASSIST_DATA_DIR; else process.env.LM_ASSIST_DATA_DIR = prevDataDir;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
