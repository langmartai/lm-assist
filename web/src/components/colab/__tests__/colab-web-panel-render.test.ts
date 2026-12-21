import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ColabWebAccountCard,
  ColabWebSummaryBar,
  buildColabSshCommand,
  formatColabRuntimeLabel,
  type ColabWebCreditsData,
} from '../ColabWebPanel';

const FIXTURE: ColabWebCreditsData = {
  defaultProfile: 'xiaoqiang3020',
  totals: {
    accounts: 2,
    computeUnitsBalance: 497.6,
    usageRatePerHour: 1.96,
    activeAssignments: 1,
  },
  accounts: [
    {
      profile: 'xiaoqiang3020',
      email: 'xiaoqiang3020@gmail.com',
      label: 'Alice',
      port: 9225,
      isDefault: true,
      reachable: true,
      tabOpen: true,
      connected: true,
      endpoint: 'gpu-l4-s-demo',
      runtime: { accelerator: 'GPU', acceleratorModel: 'L4', shape: 's' },
      computeUnitsBalance: 297.6,
      usageRatePerHour: 1.96,
      activeAssignments: 1,
      eligibleGpus: ['G4', 'A100', 'L4', 'T4'],
      ineligibleGpus: ['H100'],
      eligibleTpus: ['V6E1', 'V5E1'],
      sshHost: 'demo.trycloudflare.com',
      sshProvider: 'cloudflared',
    },
    {
      profile: 'yi.huang2013',
      email: 'yi.huang2013@gmail.com',
      label: 'Yi 2013',
      port: 9226,
      isDefault: false,
      reachable: false,
      tabOpen: false,
      error: 'DEBUG_PORT_UNREACHABLE',
      computeUnitsBalance: 200,
      usageRatePerHour: 0,
      activeAssignments: 0,
    },
  ],
};

describe('ColabWebPanel view', () => {
  it('renders aggregate credits summary, account cards, eligibility badges, and SSH command helpers', () => {
    const summaryHtml = renderToStaticMarkup(createElement(ColabWebSummaryBar, { credits: FIXTURE, loading: false }));
    expect(summaryHtml).toContain('497.60');
    expect(summaryHtml).toContain('1.96');
    expect(summaryHtml).toContain('1 / 2');

    const cardHtml = renderToStaticMarkup(
      createElement(ColabWebAccountCard, {
        account: FIXTURE.accounts[0],
        selected: true,
        busy: false,
        onSelect: () => {},
        onOpenTab: () => {},
        onDisconnectAll: () => {},
      }),
    );
    expect(cardHtml).toContain('Alice');
    expect(cardHtml).toContain(':9225');
    expect(cardHtml).toContain('Default');
    expect(cardHtml).toContain('GPU · L4');
    expect(cardHtml).toContain('demo.trycloudflare.com');
    expect(cardHtml).toContain('H100');
    expect(cardHtml).toContain('Disconnect');

    const offlineHtml = renderToStaticMarkup(
      createElement(ColabWebAccountCard, {
        account: FIXTURE.accounts[1],
        selected: false,
        busy: false,
        onSelect: () => {},
        onOpenTab: () => {},
        onDisconnectAll: () => {},
      }),
    );
    expect(offlineHtml).toContain('DEBUG_PORT_UNREACHABLE');
    expect(formatColabRuntimeLabel({ accelerator: 'GPU', acceleratorModel: 'L4' })).toBe('GPU · L4');
    expect(buildColabSshCommand('demo.trycloudflare.com', 'cloudflared')).toContain('ProxyCommand');
    expect(buildColabSshCommand('0.tcp.ngrok.io', 'ngrok', 12345)).toBe('ssh -p 12345 root@0.tcp.ngrok.io');
  });
});
