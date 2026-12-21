import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { snippetGetUsage } from '../../utils/gemini-web-via-chrome';

test('snippetGetUsage parses GEMINI_WEB_GRAPHQL rolling pools alongside MyzX6c feature caps', async () => {
  const { snippet } = snippetGetUsage();
  const mockGql = [
    {
      data: {
        viewer: {
          if_can_see_usage_limits: {
            rpcs: {
              getUsageInfo: {
                subscriptionTier: 'TIER1',
                useOverageAiCredits: false,
                pools: [
                  { poolType: 'BOUNDED_CAP_DAILY', percentageUsed: 0, remainingCredits: '20', gxu: null },
                  {
                    poolType: 'GXU_FIVE_HOURLY',
                    percentageUsed: 0.06,
                    remainingCredits: '2252',
                    gxu: { windowRefreshesAt: '2026-12-21T01:32:35.405914Z' },
                  },
                  {
                    poolType: 'GXU_WEEKLY',
                    percentageUsed: 0.04261626,
                    remainingCredits: '46322',
                    gxu: { windowRefreshesAt: '2026-12-24T07:32:35.406020Z' },
                  },
                ],
              },
            },
          },
        },
      },
    },
  ];
  const mockBatch = `)]}'\n\n${JSON.stringify([['wrb.fr', 'MyzX6c', JSON.stringify([false, [[3, true, 360, 0, null, 1]]])]])}\n`;

  const sandbox = {
    URLSearchParams,
    location: { hostname: 'gemini.google.com', href: 'https://gemini.google.com/app' },
    window: { WIZ_global_data: { SNlM0e: 'at', cfb2h: 'bl', FdrFJe: 'sid', eptZe: '/_/BardChatUi/' } },
    fetch: async (url: string) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => (url.includes('graphql') ? `)]}'\n${JSON.stringify(mockGql)}` : mockBatch),
    }),
  };

  const out = (await vm.runInNewContext(snippet, sandbox)) as {
    ok: boolean;
    features: Array<{ featureId: number; limit: number }>;
    usageLimits: {
      subscriptionTier: string;
      fiveHourly: { percentUsed: number; remainingCredits: number; windowRefreshesAt: string };
      weekly: { percentUsed: number; remainingCredits: number; windowRefreshesAt: string };
      daily: { remainingCredits: number };
    };
  };

  assert.equal(out.ok, true);
  assert.equal(out.features.length, 1);
  assert.equal(out.features[0].featureId, 3);
  assert.equal(out.usageLimits.subscriptionTier, 'TIER1');
  assert.equal(out.usageLimits.fiveHourly.percentUsed, 6);
  assert.equal(out.usageLimits.fiveHourly.remainingCredits, 2252);
  assert.equal(out.usageLimits.weekly.percentUsed, 4.26);
  assert.equal(out.usageLimits.weekly.remainingCredits, 46322);
  assert.equal(out.usageLimits.daily.remainingCredits, 20);
});
