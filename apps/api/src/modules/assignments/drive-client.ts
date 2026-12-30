import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  DATABASE,
  eq,
  inArray,
  isNotNull,
  accountPlugins,
  type Db,
} from '@repo/database';
import { decryptTokens, encryptTokens } from '../plugins/plugin-crypto';
import {
  PluginProviderService,
  type Tokens,
} from '../plugins/plugin-provider.service';
import {
  type DriveFileMetadata,
  MAX_ASSIGNMENT_FILE_BYTES,
} from './drive-link';

export const ASSIGNMENT_DRIVE_CLIENT = Symbol('ASSIGNMENT_DRIVE_CLIENT');

export type DriveInspectOutcome =
  | { ok: true; metadata: DriveFileMetadata }
  | {
      ok: false;
      reason: 'NOT_CONNECTED' | 'NEEDS_ACCESS' | 'NOT_FOUND' | 'PROVIDER_ERROR';
      message: string;
    };

export type DriveDownloadOutcome =
  | { ok: true; buffer: Buffer }
  | {
      ok: false;
      reason: 'NOT_CONNECTED' | 'NEEDS_ACCESS' | 'TOO_LARGE' | 'PROVIDER_ERROR';
      message: string;
    };

export interface DriveLookupOptions {
  targetAccountEmail?: string | null;
}

export interface VerifiedDriveAccount {
  userId: string;
  email: string;
}

export interface AssignmentDriveClient {
  isOAuthConfigured(): boolean;
  listConnectedAccounts(
    instructorUserIds: string[],
  ): Promise<VerifiedDriveAccount[]>;
  getConnectedAccountEmail(
    instructorUserIds: string[],
    options?: DriveLookupOptions,
  ): Promise<string | null>;
  inspectFile(
    instructorUserIds: string[],
    fileId: string,
    options?: DriveLookupOptions,
  ): Promise<DriveInspectOutcome>;
  downloadFile(
    instructorUserIds: string[],
    fileId: string,
    options?: DriveLookupOptions,
  ): Promise<DriveDownloadOutcome>;
}

@Injectable()
export class GoogleDriveClient implements AssignmentDriveClient {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PluginProviderService)
    private readonly providers: PluginProviderService,
  ) {}

  isOAuthConfigured(): boolean {
    return this.providers.ready('google-drive');
  }

  private async resolveAuthorizedRows(instructorUserIds: string[]): Promise<
    {
      userId: string;
      accessToken: string;
      accountEmail: string;
    }[]
  > {
    if (instructorUserIds.length === 0) return [];
    const encryptionKey = this.config.get<string>('plugins.encryptionKey');
    if (!encryptionKey) return [];

    const rows = await this.db
      .select({
        id: accountPlugins.id,
        userId: accountPlugins.userId,
        credentials: accountPlugins.credentials,
        settings: accountPlugins.settings,
      })
      .from(accountPlugins)
      .where(
        and(
          inArray(accountPlugins.userId, instructorUserIds),
          eq(accountPlugins.key, 'google-drive'),
          eq(accountPlugins.enabled, true),
          isNotNull(accountPlugins.credentials),
        ),
      );

    const priority = new Map(
      instructorUserIds.map((userId, index) => [userId, index]),
    );
    const orderedRows = [...rows].sort(
      (a, b) =>
        (priority.get(a.userId) ?? Number.MAX_SAFE_INTEGER) -
        (priority.get(b.userId) ?? Number.MAX_SAFE_INTEGER),
    );

    const resolved: {
      userId: string;
      accessToken: string;
      accountEmail: string;
    }[] = [];

    for (const row of orderedRows) {
      if (!row.credentials) continue;
      const context = `account:${row.userId}:google-drive`;
      let accessToken: string | null = null;
      try {
        const tokens = decryptTokens<Tokens>(
          row.credentials,
          encryptionKey,
          context,
        );
        const refreshed = await this.providers.refresh('google-drive', tokens);
        if (refreshed !== tokens) {
          await this.db
            .update(accountPlugins)
            .set({
              credentials: encryptTokens(refreshed, encryptionKey, context),
              updatedAt: new Date(),
            })
            .where(eq(accountPlugins.id, row.id));
        }
        accessToken = refreshed.accessToken;
      } catch {
        continue;
      }

      if (!accessToken) continue;
      const accountEmail = await this.resolveAccountEmail(row, accessToken);
      if (!accountEmail) continue;
      resolved.push({
        userId: row.userId,
        accessToken,
        accountEmail,
      });
    }

    return resolved;
  }

  private async resolveInstructorAccount(
    instructorUserIds: string[],
    targetAccountEmail?: string | null,
  ): Promise<{ accessToken: string; accountEmail: string } | null> {
    const authorized = await this.resolveAuthorizedRows(instructorUserIds);
    if (authorized.length === 0) return null;

    const normalizedTarget = targetAccountEmail?.trim().toLowerCase() || null;
    if (normalizedTarget) {
      const matched = authorized.find(
        (entry) => entry.accountEmail.trim().toLowerCase() === normalizedTarget,
      );
      return matched
        ? {
            accessToken: matched.accessToken,
            accountEmail: matched.accountEmail,
          }
        : null;
    }

    const first = authorized[0];
    return { accessToken: first.accessToken, accountEmail: first.accountEmail };
  }

  async listConnectedAccounts(
    instructorUserIds: string[],
  ): Promise<VerifiedDriveAccount[]> {
    const authorized = await this.resolveAuthorizedRows(instructorUserIds);
    return authorized.map((entry) => ({
      userId: entry.userId,
      email: entry.accountEmail,
    }));
  }

  private async resolveAccountEmail(
    row: {
      id: string;
      settings: Record<string, unknown> | null;
    },
    accessToken: string,
  ): Promise<string | null> {
    const cached =
      row.settings && typeof row.settings.accountEmail === 'string'
        ? row.settings.accountEmail.trim()
        : '';
    if (cached) return cached;

    try {
      const response = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) return null;
      const json = (await response.json()) as {
        user?: { emailAddress?: string };
      };
      const email =
        typeof json.user?.emailAddress === 'string'
          ? json.user.emailAddress.trim()
          : '';
      if (!email) return null;

      await this.db
        .update(accountPlugins)
        .set({
          settings: { ...(row.settings ?? {}), accountEmail: email },
          updatedAt: new Date(),
        })
        .where(eq(accountPlugins.id, row.id))
        .catch(() => undefined);

      return email;
    } catch {
      return null;
    }
  }

  async getConnectedAccountEmail(
    instructorUserIds: string[],
    options?: DriveLookupOptions,
  ): Promise<string | null> {
    const resolved = await this.resolveInstructorAccount(
      instructorUserIds,
      options?.targetAccountEmail,
    );
    return resolved?.accountEmail ?? null;
  }

  async inspectFile(
    instructorUserIds: string[],
    fileId: string,
    options?: DriveLookupOptions,
  ): Promise<DriveInspectOutcome> {
    const resolved = await this.resolveInstructorAccount(
      instructorUserIds,
      options?.targetAccountEmail,
    );
    if (!resolved) {
      return {
        ok: false,
        reason: 'NOT_CONNECTED',
        message:
          'The course instructor has not connected Google Drive yet. Ask your instructor to connect Google Drive or verify sharing.',
      };
    }
    const { accessToken } = resolved;

    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    );
    url.searchParams.set(
      'fields',
      'id,name,mimeType,size,trashed,capabilities(canDownload)',
    );
    url.searchParams.set('supportsAllDrives', 'true');

    try {
      const response = await fetch(url.href, {
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status === 404
      ) {
        return {
          ok: false,
          reason: 'NEEDS_ACCESS',
          message:
            'The instructor Google account cannot access this file yet. Share the file with the instructor Google account (Viewer with download enabled).',
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          reason: 'PROVIDER_ERROR',
          message: 'Google Drive could not inspect this file right now.',
        };
      }
      const data = (await response.json()) as {
        id?: string;
        name?: string;
        mimeType?: string;
        size?: string;
        trashed?: boolean;
        capabilities?: { canDownload?: boolean };
      };
      const parsedSize = data.size ? Number(data.size) : null;
      return {
        ok: true,
        metadata: {
          id: data.id ?? fileId,
          name: data.name ?? '',
          mimeType: data.mimeType ?? 'application/octet-stream',
          size: Number.isFinite(parsedSize) ? parsedSize : null,
          canDownload: data.capabilities?.canDownload !== false,
          trashed: Boolean(data.trashed),
        },
      };
    } catch {
      return {
        ok: false,
        reason: 'PROVIDER_ERROR',
        message: 'Could not reach Google Drive to inspect this file.',
      };
    }
  }

  async downloadFile(
    instructorUserIds: string[],
    fileId: string,
    options?: DriveLookupOptions,
  ): Promise<DriveDownloadOutcome> {
    const resolved = await this.resolveInstructorAccount(
      instructorUserIds,
      options?.targetAccountEmail,
    );
    if (!resolved) {
      return {
        ok: false,
        reason: 'NOT_CONNECTED',
        message: 'Google Drive is not connected for this course.',
      };
    }
    const { accessToken } = resolved;

    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    );
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');

    try {
      const response = await fetch(url.href, {
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status === 404
      ) {
        return {
          ok: false,
          reason: 'NEEDS_ACCESS',
          message:
            'The instructor Google account no longer has access to download this file.',
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          reason: 'PROVIDER_ERROR',
          message: 'Google Drive download failed.',
        };
      }
      const contentLength = Number(response.headers.get('content-length') ?? 0);
      if (contentLength > MAX_ASSIGNMENT_FILE_BYTES) {
        return {
          ok: false,
          reason: 'TOO_LARGE',
          message: 'File exceeds the 50 MiB download limit.',
        };
      }
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_ASSIGNMENT_FILE_BYTES) {
        return {
          ok: false,
          reason: 'TOO_LARGE',
          message: 'File exceeds the 50 MiB download limit.',
        };
      }
      return { ok: true, buffer: Buffer.from(arrayBuffer) };
    } catch {
      return {
        ok: false,
        reason: 'PROVIDER_ERROR',
        message: 'Google Drive download failed due to a network error.',
      };
    }
  }
}
