import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Db } from '@repo/database';
import { encryptTokens } from '../plugins/plugin-crypto';
import type { PluginProviderService } from '../plugins/plugin-provider.service';
import { GoogleDriveClient } from './drive-client';
import {
  parseGoogleDriveFileLink,
  sanitizePathSegment,
  validateSubmissionFile,
  verifyFileMagicBytes,
} from './drive-link';
import { buildStoreZip } from './zip-archive';

describe('Assignment Drive link, file validation, and ZIP archive helpers', () => {
  it('parses valid Drive file URLs and rejects folders, Google Docs, and non-Drive links', () => {
    expect(
      parseGoogleDriveFileLink(
        'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing',
      ),
    ).toEqual({
      fileId: '1AbCdEfGhIjKlMnOpQrStUvWxYz',
      canonicalUrl:
        'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view',
    });

    expect(
      parseGoogleDriveFileLink(
        'https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz',
      ).fileId,
    ).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');

    expect(() =>
      parseGoogleDriveFileLink(
        'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz',
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      parseGoogleDriveFileLink(
        'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit',
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      parseGoogleDriveFileLink('https://example.com/00142.pdf'),
    ).toThrow(BadRequestException);
  });

  it('validates leading-zero student IDs, MIME types, and download permissions', () => {
    const validPdf = validateSubmissionFile(
      {
        id: 'f1',
        name: '00142.pdf',
        mimeType: 'application/pdf',
        size: 1024,
        canDownload: true,
        trashed: false,
      },
      '00142',
      'prof@example.edu',
    );
    expect(validPdf).toEqual({
      fileStatus: 'READY',
      fileStatusDetail: null,
      extension: 'pdf',
    });

    const validZip = validateSubmissionFile(
      {
        id: 'f2',
        name: '00142.zip',
        mimeType: 'application/zip',
        size: 2048,
        canDownload: true,
        trashed: false,
      },
      '00142',
      'prof@example.edu',
    );
    expect(validZip.fileStatus).toBe('READY');
    expect(validZip.extension).toBe('zip');

    const strippedZero = validateSubmissionFile(
      {
        id: 'f3',
        name: '142.pdf',
        mimeType: 'application/pdf',
        size: 1024,
        canDownload: true,
        trashed: false,
      },
      '00142',
      'prof@example.edu',
    );
    expect(strippedZero.fileStatus).toBe('WRONG_FILENAME');

    const noDownload = validateSubmissionFile(
      {
        id: 'f4',
        name: '00142.pdf',
        mimeType: 'application/pdf',
        size: 1024,
        canDownload: false,
        trashed: false,
      },
      '00142',
      'prof@example.edu',
    );
    expect(noDownload.fileStatus).toBe('NEEDS_ACCESS');
    expect(noDownload.fileStatusDetail).toContain('prof@example.edu');

    const gdoc = validateSubmissionFile(
      {
        id: 'f5',
        name: '00142.pdf',
        mimeType: 'application/vnd.google-apps.document',
        size: null,
        canDownload: true,
        trashed: false,
      },
      '00142',
      null,
    );
    expect(gdoc.fileStatus).toBe('UNSUPPORTED_FILE');
  });

  it('verifies PDF/ZIP magic bytes, sanitizes folder segments, and builds a valid STORE ZIP', () => {
    const pdfBytes = Buffer.from('%PDF-1.4\n%fake\n', 'utf8');
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
    expect(verifyFileMagicBytes(pdfBytes, 'pdf')).toBe(true);
    expect(verifyFileMagicBytes(zipBytes, 'pdf')).toBe(false);
    expect(verifyFileMagicBytes(zipBytes, 'zip')).toBe(true);
    expect(verifyFileMagicBytes(pdfBytes, 'zip')).toBe(false);

    expect(sanitizePathSegment('CS 101: Intro / Lab?', 'course')).toBe(
      'CS 101 Intro Lab',
    );
    expect(sanitizePathSegment('..', 'fallback')).toBe('fallback');

    const archive = buildStoreZip([
      { path: 'CS 101/HW 1/00142.pdf', data: pdfBytes },
      { path: 'CS 101/HW 1/00205.zip', data: zipBytes },
    ]);
    // PKZIP local header + EOCD signature
    expect(archive.subarray(0, 4)).toEqual(
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );
    expect(archive.includes(Buffer.from('CS 101/HW 1/00142.pdf'))).toBe(true);
    expect(archive.includes(Buffer.from('CS 101/HW 1/00205.zip'))).toBe(true);
    expect(archive.includes(pdfBytes)).toBe(true);
    expect(archive.includes(zipBytes)).toBe(true);
  });

  it('binds GoogleDriveClient lookups strictly to targetAccountEmail across two instructors', async () => {
    const encryptionKey = Buffer.alloc(32, 7).toString('base64');
    const ownerId = 'inst-owner';
    const adminId = 'inst-admin';
    const rows = [
      {
        id: 'plug-owner',
        userId: ownerId,
        credentials: encryptTokens(
          { accessToken: 'token-a' },
          encryptionKey,
          `account:${ownerId}:google-drive`,
        ),
        settings: { accountEmail: 'prof.a@example.edu' },
      },
      {
        id: 'plug-admin',
        userId: adminId,
        credentials: encryptTokens(
          { accessToken: 'token-b' },
          encryptionKey,
          `account:${adminId}:google-drive`,
        ),
        settings: { accountEmail: 'prof.b@example.edu' },
      },
    ];

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve(rows),
        }),
      }),
    } as unknown as Db;

    const fakeConfig = {
      get: (k: string) =>
        k === 'plugins.encryptionKey' ? encryptionKey : undefined,
    } as unknown as ConfigService;

    const fakeProviders = {
      ready: () => true,
      refresh: (_key: string, tokens: unknown) => Promise.resolve(tokens),
    } as unknown as PluginProviderService;

    const seenAuthHeaders: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenAuthHeaders.push(headers.Authorization ?? '');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'file-1',
            name: '00142.pdf',
            mimeType: 'application/pdf',
            size: '1024',
            trashed: false,
            capabilities: { canDownload: true },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as typeof fetch;

    try {
      const client = new GoogleDriveClient(fakeDb, fakeConfig, fakeProviders);

      // Lists connected accounts in instructorUserIds priority order
      expect(await client.listConnectedAccounts([adminId, ownerId])).toEqual([
        { userId: adminId, email: 'prof.b@example.edu' },
        { userId: ownerId, email: 'prof.a@example.edu' },
      ]);
      expect(
        await client.listConnectedAccounts([ownerId, 'inst-missing', adminId]),
      ).toEqual([
        { userId: ownerId, email: 'prof.a@example.edu' },
        { userId: adminId, email: 'prof.b@example.edu' },
      ]);

      // Without targetAccountEmail, follows instructorUserIds priority order
      expect(await client.getConnectedAccountEmail([adminId, ownerId])).toBe(
        'prof.b@example.edu',
      );

      // With targetAccountEmail, selects prof.b even when ownerId is first in rows
      const ok = await client.inspectFile([ownerId, adminId], 'file-1', {
        targetAccountEmail: 'prof.b@example.edu',
      });
      expect(ok.ok).toBe(true);
      expect(seenAuthHeaders).toEqual(['Bearer token-b']);

      // Disconnected targetAccountEmail must fail with NOT_CONNECTED rather than falling back
      const missing = await client.inspectFile([ownerId, adminId], 'file-1', {
        targetAccountEmail: 'disconnected@example.edu',
      });
      expect(missing).toMatchObject({ ok: false, reason: 'NOT_CONNECTED' });
      expect(seenAuthHeaders).toEqual(['Bearer token-b']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
