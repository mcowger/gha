import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { _resetForTesting, enqueueNotifications, flushPendingNotifications, getPendingCount } from './notifier.js';
import type { RepoEntry } from './types.js';

describe('notifier', () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchCalls: Array<{ url: string; options?: RequestInit }>;
  let pushoverToken: string | undefined;
  let pushoverUser: string | undefined;

  const mockRepos: RepoEntry[] = [
    {
      owner: 'awesome-owner',
      repo: 'cool-project',
      url: 'https://github.com/awesome-owner/cool-project',
      description: 'A very cool project indeed',
      stars: 1337,
      language: 'TypeScript',
      summary: 'An LLM summary of the cool project',
      firstDiscoveredAt: '2026-07-05T12:00:00.000Z',
      mentions: [],
    },
  ];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    pushoverToken = process.env.PUSHOVER_APP_TOKEN;
    pushoverUser = process.env.PUSHOVER_USER_KEY;
    fetchCalls = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls.push({ url: input.toString(), options: init });
      return input.toString().includes('pushover')
        ? Response.json({ status: 1, request: 'test-request' })
        : new Response('ok', { status: 200 });
    }) as typeof fetch;

    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    delete process.env.NTFY_URL;
    delete process.env.PUSHOVER_APP_TOKEN;
    delete process.env.PUSHOVER_USER_KEY;
    delete process.env.PUBLIC_FEED_URL;
    delete process.env.NOTIFICATION_DEBOUNCE_MS;
    _resetForTesting();
  });

  afterEach(() => {
    _resetForTesting();
    globalThis.fetch = originalFetch;
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    delete process.env.NTFY_URL;
    if (pushoverToken === undefined) delete process.env.PUSHOVER_APP_TOKEN;
    else process.env.PUSHOVER_APP_TOKEN = pushoverToken;
    if (pushoverUser === undefined) delete process.env.PUSHOVER_USER_KEY;
    else process.env.PUSHOVER_USER_KEY = pushoverUser;
    delete process.env.PUBLIC_FEED_URL;
    delete process.env.NOTIFICATION_DEBOUNCE_MS;
  });

  test('does not send or queue an empty batch', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    enqueueNotifications([]);
    expect(getPendingCount()).toBe(0);
    await flushPendingNotifications();
    expect(fetchCalls).toHaveLength(0);
  });

  test('sends one Discord summary with the configured feed URL', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    process.env.PUBLIC_FEED_URL = 'https://gha.home.cowger.us';

    enqueueNotifications(mockRepos);
    await flushPendingNotifications();

    expect(fetchCalls).toHaveLength(1);
    const call = fetchCalls[0];
    expect(call.url).toBe('https://discord.com/api/webhooks/123');
    expect(call.options?.method).toBe('POST');
    expect(call.options?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(call.options?.body as string)).toEqual({
      content: '📋 **1 new repo to review** — https://gha.home.cowger.us',
    });
  });

  test('sends one Discord message even for more than ten repos', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    const repos = Array.from({ length: 20 }, (_, i) => ({
      ...mockRepos[0],
      repo: `repo-${i}`,
    }));

    enqueueNotifications(repos);
    await flushPendingNotifications();

    expect(fetchCalls).toHaveLength(1);
    expect(JSON.parse(fetchCalls[0].options?.body as string).content).toBe(
      '📋 **20 new repos to review** — https://gha.home.cowger.us',
    );
  });

  test('sends one ntfy summary that opens the feed URL', async () => {
    process.env.NTFY_TOPIC = 'test-topic';
    process.env.NTFY_URL = 'https://ntfy.example.com';
    process.env.PUBLIC_FEED_URL = 'https://gha.home.cowger.us';

    enqueueNotifications([...mockRepos, { ...mockRepos[0], repo: 'another-project' }]);
    await flushPendingNotifications();

    expect(fetchCalls).toHaveLength(1);
    const call = fetchCalls[0];
    expect(call.url).toBe('https://ntfy.example.com/test-topic');
    expect(call.options?.method).toBe('POST');
    expect(call.options?.headers).toEqual({
      Title: '2 new repos to review',
      Tags: 'rocket,bell',
      Click: 'https://gha.home.cowger.us',
    });
    expect(call.options?.body).toBe('2 new repos to review. Review them at https://gha.home.cowger.us');
    expect(() => new Headers(call.options?.headers)).not.toThrow();
  });

  test('sends one Pushover summary with a feed link', async () => {
    process.env.PUSHOVER_APP_TOKEN = 'app-token';
    process.env.PUSHOVER_USER_KEY = 'user-key';
    process.env.PUBLIC_FEED_URL = 'https://feed.example.com';

    enqueueNotifications([...mockRepos, { ...mockRepos[0], repo: 'another-project' }]);
    await flushPendingNotifications();

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://api.pushover.net/1/messages.json');
    expect(fetchCalls[0].options?.method).toBe('POST');
    expect(fetchCalls[0].options?.body).toBeInstanceOf(FormData);
    expect(Object.fromEntries((fetchCalls[0].options?.body as FormData).entries())).toEqual({
      token: 'app-token',
      user: 'user-key',
      message: '2 new repos to review',
      url: 'https://feed.example.com',
      url_title: 'Open repo feed',
    });
  });

  test('requires both Pushover credentials', async () => {
    process.env.PUSHOVER_APP_TOKEN = 'app-token';
    enqueueNotifications(mockRepos);
    await flushPendingNotifications();
    delete process.env.PUSHOVER_APP_TOKEN;
    process.env.PUSHOVER_USER_KEY = 'user-key';
    enqueueNotifications(mockRepos);
    await flushPendingNotifications();
    expect(fetchCalls).toHaveLength(0);
  });

  test('sends once to each configured channel', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    process.env.NTFY_TOPIC = 'test-topic';
    process.env.PUSHOVER_APP_TOKEN = 'app-token';
    process.env.PUSHOVER_USER_KEY = 'user-key';

    enqueueNotifications(mockRepos);
    await flushPendingNotifications();

    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls.map((call) => call.url)).toEqual([
      'https://discord.com/api/webhooks/123',
      'https://ntfy.sh/test-topic',
      'https://api.pushover.net/1/messages.json',
    ]);
  });

  test('deduplicates repos queued more than once', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    enqueueNotifications(mockRepos);
    enqueueNotifications([...mockRepos, { ...mockRepos[0], repo: 'another-project' }]);

    expect(getPendingCount()).toBe(2);
    await flushPendingNotifications();
    expect(JSON.parse(fetchCalls[0].options?.body as string).content).toBe(
      '📋 **2 new repos to review** — https://gha.home.cowger.us',
    );
  });

  test('resets the timer on each enqueue (pure debounce)', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    process.env.NOTIFICATION_DEBOUNCE_MS = '30';

    enqueueNotifications(mockRepos);
    await Bun.sleep(20);
    enqueueNotifications([{ ...mockRepos[0], repo: 'another-project' }]);
    await Bun.sleep(20);

    expect(fetchCalls).toHaveLength(0);
    expect(getPendingCount()).toBe(2);

    await Bun.sleep(20);
    expect(fetchCalls).toHaveLength(1);
    expect(JSON.parse(fetchCalls[0].options?.body as string).content).toBe(
      '📋 **2 new repos to review** — https://gha.home.cowger.us',
    );
  });

  test('handles Pushover API and network failures without blocking ntfy', async () => {
    process.env.PUSHOVER_APP_TOKEN = 'app-token';
    process.env.PUSHOVER_USER_KEY = 'user-key';
    process.env.NTFY_TOPIC = 'test-topic';
    const originalError = console.error;
    const errors: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      for (const fail of ['http', 'api', 'network']) {
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          fetchCalls.push({ url: input.toString() });
          if (input.toString().includes('pushover')) {
            if (fail === 'network') throw new Error('network error');
            return Response.json({ status: 0, errors: ['bad credentials'] }, { status: fail === 'http' ? 401 : 200 });
          }
          return new Response('ok');
        }) as typeof fetch;
        enqueueNotifications(mockRepos);
        await expect(flushPendingNotifications()).resolves.toBeUndefined();
      }
      expect(fetchCalls.filter((call) => call.url === 'https://ntfy.sh/test-topic')).toHaveLength(3);
      expect(errors.map((args) => args[0])).toEqual([
        'Pushover notification failed: PushoverResponseError',
        'Pushover notification failed: PushoverResponseError',
        'Pushover notification failed: PushoverResponseError',
      ]);
    } finally {
      console.error = originalError;
    }
  });

  test('handles a failed channel without rejecting the flush', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/123';
    globalThis.fetch = (async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;

    enqueueNotifications(mockRepos);
    await expect(flushPendingNotifications()).resolves.toBeUndefined();
    expect(getPendingCount()).toBe(0);
  });
});
