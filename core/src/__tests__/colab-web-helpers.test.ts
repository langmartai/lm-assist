import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildColabSshSetupScript,
  normalizeColabAccelerator,
  parseColabCcuJson,
  validateSshPublicKey,
} from '../colab/colab-web-cdp';

test('colab-web helpers normalize accelerators, parse CCU info, validate public keys, and build SSH scripts', () => {
  assert.equal(normalizeColabAccelerator('CPU'), '');
  assert.equal(normalizeColabAccelerator('T4 GPU'), 'GPU,T4');
  assert.equal(normalizeColabAccelerator('a100'), 'GPU,A100');
  assert.equal(normalizeColabAccelerator('v6e-1 TPU'), 'TPU,V6E1');
  assert.equal(normalizeColabAccelerator('v5e1'), 'TPU,V5E1');
  assert.equal(normalizeColabAccelerator('unknown-gpu'), null);

  const ccu = parseColabCcuJson([297.595, 1.96, 1, ['G4', 'A100', 'L4', 'T4'], ['H100'], null, ['V6E1', 'V5E1']]);
  assert.equal(ccu.computeUnitsBalance, 297.6);
  assert.equal(ccu.usageRatePerHour, 1.96);
  assert.equal(ccu.activeAssignments, 1);
  assert.deepEqual(ccu.eligibleGpus, ['G4', 'A100', 'L4', 'T4']);
  assert.deepEqual(ccu.ineligibleGpus, ['H100']);
  assert.deepEqual(ccu.eligibleTpus, ['V6E1', 'V5E1']);

  const pub = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyDataForTest user@host';
  assert.equal(validateSshPublicKey(pub), pub);
  assert.equal(validateSshPublicKey('-----BEGIN OPENSSH PRIVATE KEY-----\nabc'), null);
  assert.equal(validateSshPublicKey(`${pub}\nextra-line`), null);

  const cfScript = buildColabSshSetupScript({ publicKey: pub, provider: 'cloudflared' });
  assert.match(cfScript, /PasswordAuthentication no/);
  assert.match(cfScript, /cloudflared/);
  assert.match(cfScript, /COLAB_SSH_READY=1/);

  const ngScript = buildColabSshSetupScript({ publicKey: pub, provider: 'ngrok', ngrokAuthToken: 'tok123' });
  assert.match(ngScript, /pyngrok/);
  assert.match(ngScript, /COLAB_SSH_PORT=/);
});
