import { describe, expect, test } from 'bun:test';
import { _resetForTesting, enqueueNotifications, flushPendingNotifications } from './notifier.js';
import type { RepoEntry } from './types.js';

const liveEnabled =
  process.env.RUN_LIVE_TESTS === '1' && !!process.env.PUSHOVER_APP_TOKEN && !!process.env.PUSHOVER_USER_KEY;

describe.skipIf(!liveEnabled)('Pushover live API', () => {
  test('sends a notification to the configured recipient', async () => {
    const originalFetch = globalThis.fetch;
    const discord = process.env.DISCORD_WEBHOOK_URL;
    const ntfy = process.env.NTFY_TOPIC;
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    let status: number | undefined;
    let apiStatus: number | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init);
      if (input.toString() === 'https://api.pushover.net/1/messages.json') {
        status = response.status;
        apiStatus = (await response.clone().json()).status;
      }
      return response;
    }) as typeof fetch;
    try {
      enqueueNotifications([
        {
          owner: 'test',
          repo: 'pushover',
          url: 'https://github.com/test/pushover',
          description: '',
          stars: 0,
          language: null,
          summary: '',
          firstDiscoveredAt: new Date().toISOString(),
          mentions: [],
        } satisfies RepoEntry,
      ]);
      await flushPendingNotifications();
      expect(status).toBe(200);
      expect(apiStatus).toBe(1);
    } finally {
      _resetForTesting();
      globalThis.fetch = originalFetch;
      if (discord !== undefined) process.env.DISCORD_WEBHOOK_URL = discord;
      if (ntfy !== undefined) process.env.NTFY_TOPIC = ntfy;
    }
  });
});
