import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DATABASE, accountPlugins, and, eq, type Db } from '@repo/database';
import { decryptTokens, encryptTokens } from './plugin-crypto';
import type { Tokens } from './plugin-provider.service';
import { NOTION_SOURCE_ID_PATTERN } from './notion-import.dto';
import {
  extractPageTitle,
  extractRichText,
  sanitizePlainText,
  type NotionBlock,
  type NotionDatabaseObject,
  type NotionFetchedSource,
  type NotionPageObject,
} from './notion-parser';

export const NOTION_API_BASE = 'https://api.notion.com/v1';
export const NOTION_API_VERSION = '2022-06-28';
export const NOTION_MAX_PAGES = 5;
export const NOTION_MAX_ITEMS = 100;
export const NOTION_MAX_BLOCKS_PER_PAGE = 200;
export const NOTION_MAX_CONCURRENCY = 2;
export const NOTION_MAX_RETRIES = 1;
export const NOTION_SEARCH_PAGE_SIZE = 25;
export const NOTION_IMPORT_DEADLINE_MS = 45_000;
export const NOTION_MAX_EXTERNAL_REQUESTS = 40;
const NOTION_TIMEOUT_MS = 15_000;
const NOTION_MAX_RETRY_DELAY_MS = 2_000;

export type NotionFetchBudget = {
  deadlineAtMs: number;
  maxRequests: number;
  usedRequests: number;
};

export type NotionSourceSummary = {
  id: string;
  type: 'database' | 'page';
  title: string;
  lastEditedTime: string | null;
  url: string | null;
};

export type NotionSourcesPage = {
  items: NotionSourceSummary[];
  nextCursor: string | null;
  hasMore: boolean;
};

type NotionSearchEntry = {
  id: string;
  object: string;
  url?: string;
  last_edited_time?: string;
  title?: Array<{ plain_text?: string; text?: { content?: string } }>;
  properties?: NotionPageObject['properties'];
};

type NotionPaginatedResponse<T> = {
  results?: T[];
  has_more?: boolean;
  next_cursor?: string | null;
};

function safeHttpsUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function buildNotionUrl(path: string): string {
  const normalized = path.startsWith('/') ? path.slice(1) : path;
  const url = new URL(normalized, `${NOTION_API_BASE}/`);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'api.notion.com' ||
    !url.pathname.startsWith('/v1/')
  ) {
    throw new BadRequestException('Invalid Notion API endpoint.');
  }
  return url.href;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

const CONTAINER_CHILD_ALLOWED_BLOCKS = new Set([
  'paragraph',
  'bulleted_list_item',
  'numbered_list_item',
  'to_do',
  'toggle',
  'quote',
  'callout',
  'column_list',
  'column',
]);

@Injectable()
export class NotionProviderService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  private encryptionKey(): string {
    const key = this.config.get<string>('plugins.encryptionKey')?.trim();
    if (!key) {
      throw new ServiceUnavailableException(
        'Plugin encryption is not configured.',
      );
    }
    return key;
  }

  private async resolveAccessToken(userId: string): Promise<string> {
    const [entry] = await this.db
      .select({
        id: accountPlugins.id,
        userId: accountPlugins.userId,
        enabled: accountPlugins.enabled,
        credentials: accountPlugins.credentials,
        credentialsContext: accountPlugins.credentialsContext,
      })
      .from(accountPlugins)
      .where(
        and(
          eq(accountPlugins.userId, userId),
          eq(accountPlugins.key, 'notion'),
        ),
      )
      .limit(1);

    if (
      !entry ||
      !entry.enabled ||
      !entry.credentials ||
      entry.userId !== userId
    ) {
      throw new ForbiddenException(
        'Connect your Notion account before using Notion import.',
      );
    }

    const context = entry.credentialsContext ?? `account:${userId}:notion`;
    if (context !== `account:${userId}:notion`) {
      throw new ForbiddenException(
        'Notion connection context mismatch. Reconnect your account.',
      );
    }

    const key = this.encryptionKey();
    let tokens: Tokens;
    try {
      tokens = decryptTokens<Tokens>(entry.credentials, key, context);
    } catch {
      throw new ServiceUnavailableException(
        'Could not decrypt this connection. Disconnect and reconnect it.',
      );
    }

    if (!tokens?.accessToken) {
      throw new ServiceUnavailableException(
        'Notion credentials are incomplete. Disconnect and reconnect your account.',
      );
    }

    if (tokens.expiresAt && tokens.expiresAt <= Date.now() + 60_000) {
      if (!tokens.refreshToken) {
        throw new ServiceUnavailableException(
          'This connection has expired. Reconnect your account.',
        );
      }
      tokens = await this.refreshNotionTokens(
        entry.id,
        userId,
        entry.credentials,
        tokens.refreshToken,
        key,
      );
    }

    return tokens.accessToken;
  }

  private async refreshNotionTokens(
    pluginRowId: string,
    userId: string,
    previousCredentials: string,
    refreshToken: string,
    encryptionKey: string,
  ): Promise<Tokens> {
    const clientId = this.config.get<string>('plugins.notion.clientId')?.trim();
    const clientSecret = this.config
      .get<string>('plugins.notion.clientSecret')
      ?.trim();
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException(
        'This connection has expired. Reconnect your account.',
      );
    }
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const url = buildNotionUrl('oauth/token');
    const response = await this.requestWithRetry<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    }>(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Basic ${basic}`,
        'Notion-Version': NOTION_API_VERSION,
      },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    if (!response.access_token) {
      throw new BadGatewayException(
        'Notion could not refresh your connection. Reconnect your account.',
      );
    }

    const updated: Tokens = {
      accessToken: response.access_token,
      refreshToken: response.refresh_token ?? refreshToken,
      expiresAt: response.expires_in
        ? Date.now() + response.expires_in * 1000
        : undefined,
    };
    const context = `account:${userId}:notion`;
    const [saved] = await this.db
      .update(accountPlugins)
      .set({
        credentials: encryptTokens(updated, encryptionKey, context),
        credentialsContext: context,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(accountPlugins.id, pluginRowId),
          eq(accountPlugins.userId, userId),
          eq(accountPlugins.key, 'notion'),
          eq(accountPlugins.enabled, true),
          eq(accountPlugins.credentials, previousCredentials),
        ),
      )
      .returning({ id: accountPlugins.id });

    if (!saved) {
      const [current] = await this.db
        .select({
          enabled: accountPlugins.enabled,
          hasCreds: accountPlugins.credentials,
        })
        .from(accountPlugins)
        .where(eq(accountPlugins.id, pluginRowId))
        .limit(1);
      if (!current?.enabled || !current.hasCreds) {
        throw new ForbiddenException(
          'Connect your Notion account before using Notion import.',
        );
      }
      throw new ConflictException(
        'Your Notion connection was updated concurrently. Please retry.',
      );
    }

    return updated;
  }

  private async requestNotion<T>(
    accessToken: string,
    path: string,
    init: {
      method?: 'GET' | 'POST';
      body?: unknown;
      budget?: NotionFetchBudget;
    } = {},
  ): Promise<T> {
    const url = buildNotionUrl(path);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Notion-Version': NOTION_API_VERSION,
      Accept: 'application/json',
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(init.body);
    }

    return this.requestWithRetry<T>(
      url,
      {
        method: init.method ?? 'GET',
        headers,
        body: serializedBody,
      },
      init.budget,
    );
  }

  private retryDelayMs(response: Response): number {
    const header = response.headers.get('retry-after');
    if (header !== null) {
      const parsed = Number(header);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.min(parsed * 1000, NOTION_MAX_RETRY_DELAY_MS);
      }
    }
    return 250;
  }

  private async requestWithRetry<T>(
    url: string,
    init: RequestInit,
    budget?: NotionFetchBudget,
  ): Promise<T> {
    for (let attempt = 0; attempt <= NOTION_MAX_RETRIES; attempt++) {
      let timeoutMs = NOTION_TIMEOUT_MS;
      if (budget) {
        const remainingMs = budget.deadlineAtMs - Date.now();
        if (remainingMs <= 0) {
          throw new GatewayTimeoutException(
            'Notion import timed out before completing. Try a smaller page or database.',
          );
        }
        if (budget.usedRequests >= budget.maxRequests) {
          throw new BadGatewayException(
            'Notion import exceeded its external request budget. Try a smaller page or database.',
          );
        }
        budget.usedRequests += 1;
        timeoutMs = Math.min(NOTION_TIMEOUT_MS, remainingMs);
      }

      let response: Response;
      try {
        response = await fetch(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (budget && budget.deadlineAtMs <= Date.now()) {
          throw new GatewayTimeoutException(
            'Notion import timed out before completing. Try a smaller page or database.',
          );
        }
        throw new BadGatewayException(
          'Notion could not complete this request. Check permissions, rate limits, or reconnect your account.',
        );
      }

      if (
        (response.status === 429 || response.status === 503) &&
        attempt < NOTION_MAX_RETRIES
      ) {
        const delayMs = this.retryDelayMs(response);
        if (budget) {
          const remainingMs = budget.deadlineAtMs - Date.now();
          if (
            remainingMs <= delayMs ||
            budget.usedRequests >= budget.maxRequests
          ) {
            throw new GatewayTimeoutException(
              'Notion import timed out while waiting for rate limits. Try again shortly.',
            );
          }
        }
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        continue;
      }

      if (response.status === 404) {
        throw new NotFoundException(
          'The selected Notion page or database was not found or is not shared with this integration.',
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new BadGatewayException(
          'Notion authorization is invalid or missing access to this resource. Reconnect or re-share it.',
        );
      }

      if (!response.ok) {
        throw new BadGatewayException(
          'Notion could not complete this request. Check permissions, rate limits, or reconnect your account.',
        );
      }

      try {
        return (await response.json()) as T;
      } catch {
        throw new BadGatewayException(
          'Notion returned an unreadable response. Try again shortly.',
        );
      }
    }

    throw new BadGatewayException(
      'Notion could not complete this request. Check permissions, rate limits, or reconnect your account.',
    );
  }

  async listSources(
    userId: string,
    cursor?: string,
  ): Promise<NotionSourcesPage> {
    const accessToken = await this.resolveAccessToken(userId);
    const payload: Record<string, unknown> = {
      page_size: NOTION_SEARCH_PAGE_SIZE,
      sort: { direction: 'descending', timestamp: 'last_edited_time' },
    };
    if (cursor?.trim()) {
      payload.start_cursor = cursor.trim();
    }

    const response = await this.requestNotion<
      NotionPaginatedResponse<NotionSearchEntry>
    >(accessToken, 'search', {
      method: 'POST',
      body: payload,
    });

    const items: NotionSourceSummary[] = (response.results ?? [])
      .filter(
        (entry): entry is NotionSearchEntry & { object: 'database' | 'page' } =>
          Boolean(entry?.id) &&
          (entry.object === 'database' || entry.object === 'page'),
      )
      .slice(0, NOTION_SEARCH_PAGE_SIZE)
      .map((entry) => {
        const title =
          entry.object === 'database'
            ? extractRichText(entry.title, 128) || 'Untitled database'
            : extractPageTitle(
                { id: entry.id, properties: entry.properties },
                'Untitled page',
                128,
              );
        return {
          id: entry.id,
          type: entry.object,
          title,
          lastEditedTime: entry.last_edited_time
            ? sanitizePlainText(entry.last_edited_time, 64) || null
            : null,
          url: safeHttpsUrl(entry.url),
        };
      });

    const nextCursor =
      response.has_more && response.next_cursor ? response.next_cursor : null;
    return {
      items,
      nextCursor,
      hasMore: Boolean(nextCursor),
    };
  }

  private async fetchBlocksBounded(
    accessToken: string,
    blockId: string,
    budget = NOTION_MAX_BLOCKS_PER_PAGE,
    fetchBudget?: NotionFetchBudget,
  ): Promise<{ blocks: NotionBlock[]; truncated: boolean }> {
    const collected: NotionBlock[] = [];
    let cursor: string | undefined;
    let truncated = false;

    for (let page = 0; page < NOTION_MAX_PAGES; page++) {
      if (
        fetchBudget &&
        (fetchBudget.usedRequests >= fetchBudget.maxRequests ||
          fetchBudget.deadlineAtMs <= Date.now())
      ) {
        truncated = true;
        break;
      }
      const remaining = budget - collected.length;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const pageSize = Math.min(100, remaining);
      const query = new URLSearchParams({ page_size: String(pageSize) });
      if (cursor) query.set('start_cursor', cursor);

      const res = await this.requestNotion<
        NotionPaginatedResponse<NotionBlock>
      >(
        accessToken,
        `blocks/${encodeURIComponent(blockId)}/children?${query.toString()}`,
        { method: 'GET', budget: fetchBudget },
      );

      const batch = Array.isArray(res.results) ? res.results : [];
      for (const block of batch) {
        if (collected.length >= budget) {
          truncated = true;
          break;
        }
        collected.push(block);
      }

      if (!res.has_more || !res.next_cursor) {
        break;
      }
      if (collected.length >= budget || page === NOTION_MAX_PAGES - 1) {
        truncated = true;
        break;
      }
      cursor = res.next_cursor;
    }

    return { blocks: collected, truncated };
  }

  async fetchSourceContent(
    userId: string,
    sourceId: string,
    sourceType: 'database' | 'page',
    budgetOverrides?: { deadlineMs?: number; maxRequests?: number },
  ): Promise<NotionFetchedSource> {
    if (!NOTION_SOURCE_ID_PATTERN.test(sourceId)) {
      throw new BadRequestException('Invalid Notion source identifier.');
    }
    const fetchBudget: NotionFetchBudget = {
      deadlineAtMs:
        Date.now() + (budgetOverrides?.deadlineMs ?? NOTION_IMPORT_DEADLINE_MS),
      maxRequests: budgetOverrides?.maxRequests ?? NOTION_MAX_EXTERNAL_REQUESTS,
      usedRequests: 0,
    };
    const accessToken = await this.resolveAccessToken(userId);

    if (sourceType === 'database') {
      const database = await this.requestNotion<NotionDatabaseObject>(
        accessToken,
        `databases/${encodeURIComponent(sourceId)}`,
        { method: 'GET', budget: fetchBudget },
      );

      const pages: NotionPageObject[] = [];
      let cursor: string | undefined;
      let truncated = false;
      let truncationReason: string | undefined;

      for (let pageIndex = 0; pageIndex < NOTION_MAX_PAGES; pageIndex++) {
        if (fetchBudget.usedRequests >= fetchBudget.maxRequests) {
          truncated = true;
          truncationReason =
            'Notion import reached its external request limit; remaining content was omitted.';
          break;
        }
        const remaining = NOTION_MAX_ITEMS - pages.length;
        if (remaining <= 0) {
          truncated = true;
          truncationReason = `Database import is limited to ${NOTION_MAX_ITEMS} items across ${NOTION_MAX_PAGES} pages.`;
          break;
        }
        const pageSize = Math.min(50, remaining);
        const res = await this.requestNotion<
          NotionPaginatedResponse<NotionPageObject>
        >(accessToken, `databases/${encodeURIComponent(sourceId)}/query`, {
          method: 'POST',
          body: {
            page_size: pageSize,
            ...(cursor ? { start_cursor: cursor } : {}),
          },
          budget: fetchBudget,
        });

        const batch = Array.isArray(res.results) ? res.results : [];
        for (const item of batch) {
          if (pages.length >= NOTION_MAX_ITEMS) {
            truncated = true;
            truncationReason = `Database import is limited to ${NOTION_MAX_ITEMS} items across ${NOTION_MAX_PAGES} pages.`;
            break;
          }
          if (item?.id) pages.push(item);
        }

        if (!res.has_more || !res.next_cursor) {
          break;
        }
        if (
          pages.length >= NOTION_MAX_ITEMS ||
          pageIndex === NOTION_MAX_PAGES - 1
        ) {
          truncated = true;
          truncationReason = `Database import is limited to ${NOTION_MAX_ITEMS} items across ${NOTION_MAX_PAGES} pages.`;
          break;
        }
        cursor = res.next_cursor;
      }

      let anyCardBlocksTruncated = false;
      let budgetTruncated = false;
      const items = await mapWithConcurrency(
        pages,
        NOTION_MAX_CONCURRENCY,
        async (page) => {
          if (!NOTION_SOURCE_ID_PATTERN.test(page.id)) {
            return { page, blocks: [] };
          }
          if (fetchBudget.usedRequests >= fetchBudget.maxRequests) {
            budgetTruncated = true;
            return { page, blocks: [] };
          }
          const result = await this.fetchBlocksBounded(
            accessToken,
            page.id,
            NOTION_MAX_BLOCKS_PER_PAGE,
            fetchBudget,
          );
          if (result.truncated) anyCardBlocksTruncated = true;
          return { page, blocks: result.blocks };
        },
      );

      if (budgetTruncated) {
        truncated = true;
        truncationReason =
          truncationReason ??
          'Notion import reached its external request limit; remaining content was omitted.';
      } else if (anyCardBlocksTruncated) {
        truncated = true;
        truncationReason =
          truncationReason ??
          `Page block content is limited to ${NOTION_MAX_BLOCKS_PER_PAGE} blocks per page.`;
      }

      return {
        sourceType: 'database',
        sourceId,
        database,
        items,
        truncated,
        truncationReason,
      };
    }

    const page = await this.requestNotion<NotionPageObject>(
      accessToken,
      `pages/${encodeURIComponent(sourceId)}`,
      { method: 'GET', budget: fetchBudget },
    );

    const topLevel = await this.fetchBlocksBounded(
      accessToken,
      sourceId,
      NOTION_MAX_BLOCKS_PER_PAGE,
      fetchBudget,
    );
    let truncated = topLevel.truncated;
    let remainingBudget = NOTION_MAX_BLOCKS_PER_PAGE - topLevel.blocks.length;

    const childEligible = topLevel.blocks.filter(
      (block) =>
        Boolean(block.id) &&
        Boolean(block.has_children) &&
        Boolean(block.type) &&
        CONTAINER_CHILD_ALLOWED_BLOCKS.has(block.type!) &&
        NOTION_SOURCE_ID_PATTERN.test(block.id!),
    );

    const childrenByParent = new Map<string, NotionBlock[]>();
    let budgetTruncated = false;
    if (childEligible.length > 0 && remainingBudget > 0) {
      const childResults = await mapWithConcurrency(
        childEligible,
        NOTION_MAX_CONCURRENCY,
        async (block) => {
          if (fetchBudget.usedRequests >= fetchBudget.maxRequests) {
            budgetTruncated = true;
            return {
              parentId: block.id!,
              blocks: [] as NotionBlock[],
              truncated: true,
            };
          }
          const perParentBudget = Math.min(50, NOTION_MAX_BLOCKS_PER_PAGE);
          return {
            parentId: block.id!,
            ...(await this.fetchBlocksBounded(
              accessToken,
              block.id!,
              perParentBudget,
              fetchBudget,
            )),
          };
        },
      );

      for (const childRes of childResults) {
        if (childRes.truncated) truncated = true;
        if (remainingBudget <= 0) {
          if (childRes.blocks.length > 0) truncated = true;
          continue;
        }
        if (childRes.blocks.length > remainingBudget) {
          childrenByParent.set(
            childRes.parentId,
            childRes.blocks.slice(0, remainingBudget),
          );
          remainingBudget = 0;
          truncated = true;
        } else {
          childrenByParent.set(childRes.parentId, childRes.blocks);
          remainingBudget -= childRes.blocks.length;
        }
      }
    } else if (childEligible.length > 0 && remainingBudget <= 0) {
      truncated = true;
    }

    const flattenedBlocks: NotionBlock[] = [];
    for (const block of topLevel.blocks) {
      flattenedBlocks.push(block);
      if (block.id && childrenByParent.has(block.id)) {
        flattenedBlocks.push(...childrenByParent.get(block.id)!);
      }
    }

    return {
      sourceType: 'page',
      sourceId,
      page,
      blocks: flattenedBlocks,
      truncated,
      truncationReason: budgetTruncated
        ? 'Notion import reached its external request limit; remaining content was omitted.'
        : truncated
          ? `Page import is limited to ${NOTION_MAX_BLOCKS_PER_PAGE} blocks.`
          : undefined,
    };
  }
}
