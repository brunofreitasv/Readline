import 'server-only';

import { z } from 'zod';
import type { BufferConfig } from './config';

const ENDPOINT = 'https://api.buffer.com';
const MAX_BODY_BYTES = 256 * 1024;
const MAX_COPY_LENGTH = 10_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const RECENT_LIMIT = 50;

const GRAPHQL_ERROR_CODES = {
  UNAUTHORIZED: 'invalid_key',
  RATE_LIMIT_EXCEEDED: 'rate_limited',
  UNEXPECTED: 'unavailable',
  UNAUTHENTICATED: 'invalid_key',
  INVALID_API_KEY: 'invalid_key',
  FORBIDDEN: 'insufficient_scope',
  INSUFFICIENT_SCOPE: 'insufficient_scope',
  RATE_LIMITED: 'rate_limited',
  TOO_MANY_REQUESTS: 'rate_limited',
  INTERNAL_SERVER_ERROR: 'unavailable',
  SERVICE_UNAVAILABLE: 'unavailable',
} as const;

export type BufferTransportErrorCode = 'invalid_key' | 'insufficient_scope' | 'rate_limited' |
  'unavailable' | 'invalid_response' | 'rejected' | 'unknown_effect';

export type BufferVerifiedIdentity = { id: string; organizations: readonly { id: string }[] };

export class BufferError extends Error {
  constructor(readonly code: BufferTransportErrorCode, readonly verifiedIdentity?: BufferVerifiedIdentity, readonly httpStatus?: number) {
    super(`Buffer request failed: ${code}`);
    this.name = 'BufferError';
  }
}

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.:@-]+$/);
const timestamp = z.iso.datetime({ offset: true });
const supportedService = z.enum(['twitter', 'linkedin', 'substack']);
const providerService = z.enum([
  ...supportedService.options, 'bluesky', 'facebook', 'googlebusiness', 'instagram', 'mastodon',
  'pinterest', 'startPage', 'threads', 'tiktok', 'whatsapp', 'youtube',
]);
const channelAction = z.enum([
  'approvePosts', 'backfillChannel', 'cleanQueue', 'deleteDrafts', 'emptyQueue', 'exportInsights',
  'interactWithTakeaways', 'manageCapabilities', 'manageChannelSettings', 'manageComments',
  'manageDms', 'manageIntegrations', 'managePostingSchedule', 'manageUpdates', 'publishStartPage',
  'readUpdates', 'reconnectChannel', 'removeChannel', 'scheduleUpdates', 'shuffleQueue',
  'viewCapabilities', 'viewChannel', 'viewComments', 'viewDms', 'viewInsights', 'viewPublish', 'viewUpdates',
]);
const name = z.string().min(1).max(256);
const org = z.object({ id, name });
const channel = z.object({
  id, organizationId: id, name, displayName: z.string().max(256).nullable(), service: providerService,
  isDisconnected: z.boolean(), isLocked: z.boolean(), isQueuePaused: z.boolean(),
  allowedActions: z.array(channelAction).max(64),
});

export type BufferChannel = Omit<z.infer<typeof channel>, 'service'> & {
  service: z.infer<typeof supportedService>;
};
export type BufferAccount = { id: string; organizations: (z.infer<typeof org> & { channels: BufferChannel[] })[] };

const receipt = z.object({
  id, channelId: id, status: z.enum(['draft', 'needs_approval', 'scheduled', 'sending', 'sent', 'error']),
  text: z.string().max(MAX_COPY_LENGTH),
  createdAt: timestamp, dueAt: timestamp.nullable(), sentAt: timestamp.nullable(),
  externalLink: z.string().max(4096).nullable(),
});

export type BufferPostReceipt = z.infer<typeof receipt>;
export type BufferPostInput = Readonly<{ channelId: string; text: string; mode: BufferConfig['mode'] }>;

const ACCOUNT_QUERY = 'query ReadlineAccount { account { id organizations { id name } } }';
const CHANNEL_QUERY = `query ReadlineChannels($input: ChannelsInput!) {
  channels(input: $input) {
    id organizationId name displayName service isDisconnected isLocked isQueuePaused allowedActions
  }
}`;
const POST_FIELDS = 'id channelId status text createdAt dueAt sentAt externalLink';
const CREATE_POST = `mutation ReadlineCreatePost($input: CreatePostInput!) {
  createPost(input: $input) { __typename ... on PostActionSuccess { post { ${POST_FIELDS} } } }
}`;
const DELETE_POST = `mutation ReadlineDeletePost($input: DeletePostInput!) {
  deletePost(input: $input) { __typename ... on DeletePostSuccess { id } }
}`;
const GET_POST = `query ReadlinePost($input: PostInput!) { post(input: $input) { ${POST_FIELDS} } }`;
const RECENT_POSTS = `query ReadlineRecentPosts($input: PostsInput!) {
  posts(input: $input, first: ${RECENT_LIMIT}) {
    edges { node { ${POST_FIELDS} } }
    pageInfo { hasNextPage }
  }
}`;

const accountSchema = z.object({ account: z.object({ id, organizations: z.array(org).max(20) }) });
const channelsSchema = z.object({ channels: z.array(channel).max(500) });
const postSchema = z.object({ post: receipt });
const mutationSchema = z.object({ createPost: z.object({ __typename: z.string(), post: z.unknown().optional() }) });
const recentSchema = z.object({
  posts: z.object({
    edges: z.array(z.object({ node: receipt })).max(RECENT_LIMIT),
    pageInfo: z.object({ hasNextPage: z.literal(false) }),
  }),
});
const envelope = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({
    extensions: z.object({ code: z.string().optional() }).optional(),
  })).optional(),
});

type FetchOptions = { fetch?: typeof fetch; timeoutMs?: number };

function parse<T>(schema: z.ZodType<T>, value: unknown, code: BufferTransportErrorCode): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BufferError(code);
  return result.data;
}

function httpError(status: number, mutation: boolean): BufferError {
  if (status === 401) return new BufferError('invalid_key', undefined, status);
  if (status === 403) return new BufferError('insufficient_scope', undefined, status);
  if (status === 429) return new BufferError('rate_limited', undefined, status);
  if (mutation) return new BufferError('unknown_effect', undefined, status);
  return new BufferError(status >= 500 ? 'unavailable' : 'invalid_response', undefined, status);
}

function safeLink(value: string | null): string | null {
  if (value === null) return null;
  try {
    const link = new URL(value);
    const trusted = ['x.com', 'twitter.com', 'linkedin.com', 'substack.com'];
    if (link.protocol !== 'https:' || link.port || link.username || link.password ||
        !trusted.some(host => link.hostname === host || link.hostname.endsWith(`.${host}`))) return null;
    return link.href;
  } catch {
    return null;
  }
}

function safeReceipt(post: BufferPostReceipt): BufferPostReceipt {
  return { ...post, externalLink: safeLink(post.externalLink) };
}

function cancel(body: ReadableStream<Uint8Array> | null) {
  if (body) void body.cancel().catch(() => {});
}

async function readBody(response: Response, code: BufferTransportErrorCode): Promise<unknown> {
  const body = response.body;
  if (Number(response.headers.get('content-length')) > MAX_BODY_BYTES || !body) {
    cancel(body);
    throw new BufferError(code);
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let value = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw new BufferError(code);
      value += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(value + decoder.decode()) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => {});
    // Syntax/UTF-8 errors are malformed responses; interrupted I/O is unavailable.
    if (error instanceof BufferError || error instanceof SyntaxError) throw new BufferError(code);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export class BufferClient {
  readonly #config: BufferConfig;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  #account: BufferAccount | null = null;
  #rateLimited = false;

  get rateLimited(): boolean { return this.#rateLimited; }

  constructor(config: BufferConfig, options: FetchOptions = {}) {
    this.#config = { ...config };
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeoutMs = Math.max(1, Math.min(DEFAULT_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  }

  async #request(query: string, variables: object, mutation = false): Promise<unknown> {
    const controller = new AbortController();
    const effect = mutation ? 'unknown_effect' : 'invalid_response';
    const expired = mutation ? 'unknown_effect' : 'unavailable';
    const key = this.#config.apiKey;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const operation = async () => {
      const response = await this.#fetch(ENDPOINT, {
        method: 'POST', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      if (response.redirected || !response.ok) {
        cancel(response.body);
        throw response.redirected ? new BufferError(effect) : httpError(response.status, mutation);
      }
      const result = parse(envelope, await readBody(response, effect), effect);
      if (result.errors?.length) {
        // GraphQL execution can report field errors after a successful mutation.
        // The throttle signal is actionable, but the mutation remains ambiguous.
        const codes = result.errors.map(error => error.extensions?.code);
        if (codes.some(code => code && Object.hasOwn(GRAPHQL_ERROR_CODES, code)
          && GRAPHQL_ERROR_CODES[code as keyof typeof GRAPHQL_ERROR_CODES] === 'rate_limited')) {
          throw new BufferError('rate_limited');
        }
        const first = codes[0];
        if (!mutation && first && codes.every(code => code === first) && Object.hasOwn(GRAPHQL_ERROR_CODES, first)) {
          throw new BufferError(GRAPHQL_ERROR_CODES[first as keyof typeof GRAPHQL_ERROR_CODES]);
        }
        throw new BufferError(effect);
      }
      return result.data;
    };

    try {
      return await Promise.race([operation(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new BufferError(expired));
          controller.abort();
        }, this.#timeoutMs);
      })]);
    } catch (error) {
      if (error instanceof BufferError) {
        if (error.code === 'rate_limited') this.#rateLimited = true;
        throw error;
      }
      throw new BufferError(expired);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  #protect<T>(value: T, code: BufferTransportErrorCode): T {
    if (this.#config.apiKey && JSON.stringify(value).includes(JSON.stringify(this.#config.apiKey).slice(1, -1))) {
      throw new BufferError(code);
    }
    return value;
  }

  async discover(): Promise<BufferAccount> {
    this.#account = null;
    const { account } = parse(accountSchema, await this.#request(ACCOUNT_QUERY, {}), 'invalid_response');
    const orgIds = new Set(account.organizations.map(org => org.id));
    if (orgIds.size !== account.organizations.length) throw new BufferError('invalid_response');

    const identity = this.#protect({
      id: account.id, organizations: account.organizations.map(({ id }) => ({ id })),
    }, 'invalid_response');
    try {
      const checks = await Promise.allSettled(account.organizations.map(async organization => {
        const { channels } = parse(channelsSchema, await this.#request(CHANNEL_QUERY, {
          input: { organizationId: organization.id },
        }), 'invalid_response');
        const seen = new Set<string>();
        const supported: BufferChannel[] = [];
        for (const candidate of channels) {
          if (candidate.organizationId !== organization.id || seen.has(candidate.id)) throw new BufferError('invalid_response');
          seen.add(candidate.id);
          const service = supportedService.safeParse(candidate.service);
          if (service.success) supported.push({ ...candidate, service: service.data });
        }
        return { ...organization, channels: supported };
      }));
      if (this.#rateLimited) throw new BufferError('rate_limited');
      const organizations = checks.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
      const discovered = this.#protect({ id: account.id, organizations }, 'invalid_response');
      this.#account = structuredClone(discovered);
      return discovered;
    } catch (error) {
      throw new BufferError(error instanceof BufferError ? error.code : 'unavailable', identity, error instanceof BufferError ? error.httpStatus : undefined);
    }
  }

  async createPost(input: BufferPostInput): Promise<BufferPostReceipt> {
    const { channelId, text, mode } = parse(z.object({
      channelId: id,
      text: z.string().max(MAX_COPY_LENGTH).refine(value => value.trim().length > 0),
      mode: z.enum(['draft', 'live']),
    }), input, 'rejected');
    if (mode === 'live' && this.#config.mode !== 'live') throw new BufferError('rejected');
    this.#protect({ channelId, text }, 'rejected');

    const { createPost } = parse(mutationSchema, await this.#request(CREATE_POST, {
      input: {
        channelId, text, aiAssisted: true, assets: [], needsApproval: false,
        mode: 'addToQueue', schedulingType: 'automatic', saveToDraft: mode === 'draft',
      },
    }, true), 'unknown_effect');

    switch (createPost.__typename) {
      case 'UnauthorizedError': throw new BufferError('insufficient_scope');
      case 'NotFoundError':
      case 'LimitReachedError':
      case 'InvalidInputError': throw new BufferError('rejected');
      case 'PostActionSuccess': break;
      default: throw new BufferError('unknown_effect');
    }

    const post = this.#protect(parse(receipt, createPost.post, 'unknown_effect'), 'unknown_effect');
    if (post.channelId !== channelId || post.text !== text ||
        (mode === 'draft' && !['draft', 'needs_approval'].includes(post.status))) {
      throw new BufferError('unknown_effect');
    }
    return safeReceipt(post);
  }

  async deletePost(postId: string): Promise<void> {
    const input = this.#protect({ id: parse(id, postId, 'rejected') }, 'rejected');
    const result = parse(z.object({ deletePost: z.object({ __typename: z.literal('DeletePostSuccess'), id }) }),
      await this.#request(DELETE_POST, { input }, true), 'unknown_effect');
    if (result.deletePost.id !== postId) throw new BufferError('unknown_effect');
  }

  async getPost(postId: string): Promise<BufferPostReceipt> {
    const input = this.#protect({ id: parse(id, postId, 'rejected') }, 'rejected');
    const { post } = parse(postSchema, await this.#request(GET_POST, { input }), 'invalid_response');
    if (post.id !== postId) throw new BufferError('invalid_response');
    return safeReceipt(this.#protect(post, 'invalid_response'));
  }

  async listRecentPosts(channelId: string, since: string, organizationId?: string): Promise<BufferPostReceipt[]> {
    parse(id, channelId, 'rejected');
    parse(timestamp, since, 'rejected');
    if (organizationId === undefined) {
      const account = this.#account ?? await this.discover();
      const candidates = account.organizations.filter(org => org.channels.some(
        channel => channel.id === channelId && channel.allowedActions.includes('readUpdates'),
      ));
      if (candidates.length !== 1) throw new BufferError('rejected');
      organizationId = candidates[0].id;
    }

    const input = this.#protect({
      organizationId: parse(id, organizationId, 'rejected'),
      filter: { channelIds: [channelId], createdAt: { start: since } },
    }, 'rejected');

    const { posts } = parse(recentSchema, await this.#request(RECENT_POSTS, { input }), 'invalid_response');
    const seen = new Set<string>();
    return posts.edges.map(({ node: post }) => {
      if (post.channelId !== channelId || Date.parse(post.createdAt) < Date.parse(since) || seen.has(post.id)) {
        throw new BufferError('invalid_response');
      }
      seen.add(post.id);
      return safeReceipt(this.#protect(post, 'invalid_response'));
    });
  }
}
