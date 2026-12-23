import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeFleetGeminiAccounts,
  selectGeminiExecutionTarget,
  type NodeGeminiSnapshot,
} from '../utils/gemini-web-peer';

const linux117Unready: NodeGeminiSnapshot = {
  node: 'gw4-117',
  hostname: 'ubuntu-Virtual-Machine',
  isLocal: true,
  defaultProfile: 'default',
  purposeDefaults: {},
  accounts: [
    {
      profile: 'default',
      port: 9225,
      email: null,
      label: null,
      isDefault: true,
      lastLoggedIn: false,
      live: { reachable: false, loggedIn: false },
    },
  ],
};

const win107Ready: NodeGeminiSnapshot = {
  node: 'gw4-107',
  hostname: 'DESKTOP-GDKLATG',
  isLocal: false,
  defaultProfile: 'xiaoqiang3020',
  purposeDefaults: { 'trade-chat': 'yi.huang2013' },
  accounts: [
    {
      profile: 'xiaoqiang3020',
      port: 9225,
      email: 'xiaoqiang3020@gmail.com',
      label: 'Alice',
      isDefault: true,
      lastLoggedIn: true,
      live: { reachable: true, loggedIn: true },
    },
    {
      profile: 'yi.huang2013',
      port: 9226,
      email: 'yi.huang2013@gmail.com',
      label: 'Yi 2013',
      isDefault: false,
      lastLoggedIn: true,
      live: { reachable: true, loggedIn: true },
    },
  ],
};

test('selectGeminiExecutionTarget: auto-falls back to peer purpose binding when local has no ready account', () => {
  const target = selectGeminiExecutionTarget(linux117Unready, [win107Ready], {
    purpose: 'trade-chat',
  });
  assert.equal(target.isLocal, false);
  assert.equal(target.peerNode, 'gw4-107');
  assert.equal(target.account, 'yi.huang2013');
});

test('selectGeminiExecutionTarget: falls back to peer defaultProfile when purpose is unbound', () => {
  const target = selectGeminiExecutionTarget(linux117Unready, [win107Ready], {
    purpose: 'other-purpose',
  });
  assert.equal(target.isLocal, false);
  assert.equal(target.peerNode, 'gw4-107');
  assert.equal(target.account, 'xiaoqiang3020');
});

test('selectGeminiExecutionTarget: stays local when localOnly=true (loop guard)', () => {
  const target = selectGeminiExecutionTarget(linux117Unready, [win107Ready], {
    localOnly: true,
    purpose: 'trade-chat',
  });
  assert.equal(target.isLocal, true);
});

test('selectGeminiExecutionTarget: local-first when local has a ready account and no explicit peer account is asked', () => {
  const localReady: NodeGeminiSnapshot = {
    ...win107Ready,
    isLocal: true,
  };
  const target = selectGeminiExecutionTarget(localReady, [linux117Unready], {
    purpose: 'trade-chat',
  });
  assert.equal(target.isLocal, true);
});

test('selectGeminiExecutionTarget: explicit peer account routes to owning peer', () => {
  const target = selectGeminiExecutionTarget(linux117Unready, [win107Ready], {
    account: 'Alice',
  });
  assert.equal(target.isLocal, false);
  assert.equal(target.peerNode, 'gw4-107');
  assert.equal(target.account, 'xiaoqiang3020');
});

test('mergeFleetGeminiAccounts: promotes ready peer accounts and drops unlogged-in local default placeholder', () => {
  const merged = mergeFleetGeminiAccounts(linux117Unready, [win107Ready]);
  assert.equal(merged.defaultProfile, 'xiaoqiang3020');
  assert.equal(merged.purposeDefaults['trade-chat'], 'yi.huang2013');
  assert.equal(merged.accounts.length, 2);
  assert.equal(merged.accounts[0].profile, 'xiaoqiang3020');
  assert.equal(merged.accounts[0].isLocal, false);
  assert.equal(merged.accounts[0].hostname, 'DESKTOP-GDKLATG');
  assert.equal(merged.accounts[0].isDefault, true);
});
