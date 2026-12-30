import { BadRequestException } from '@nestjs/common';

export type AssignmentFileStatus =
  | 'READY'
  | 'NEEDS_ACCESS'
  | 'WRONG_FILENAME'
  | 'UNSUPPORTED_FILE';

export type DriveFileMetadata = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  canDownload: boolean;
  trashed: boolean;
};

export const MAX_ASSIGNMENT_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB

const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

const PDF_MIME_TYPES = new Set(['application/pdf']);
const ZIP_MIME_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'multipart/x-zip',
]);

export function parseGoogleDriveFileLink(rawUrl: string): {
  fileId: string;
  canonicalUrl: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new BadRequestException('Paste a Google Drive file link.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(
      'Enter a valid Google Drive file URL (for example, https://drive.google.com/file/d/.../view).',
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestException('Google Drive file links must use https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'docs.google.com') {
    throw new BadRequestException(
      'Google Docs, Sheets, Slides, and Forms are not supported. Export your work as a PDF or ZIP named with your student ID and submit a Google Drive file link.',
    );
  }
  if (host !== 'drive.google.com') {
    throw new BadRequestException(
      'Submit a Google Drive file link from drive.google.com (not an external website).',
    );
  }
  if (parsed.pathname.includes('/folders/')) {
    throw new BadRequestException(
      'Google Drive folder links are not accepted. Submit a single PDF or ZIP file link named with your student ID.',
    );
  }

  let fileId: string | null = null;
  const fileMatch = parsed.pathname.match(/\/file\/d\/([^/]+)/);
  if (fileMatch?.[1]) {
    fileId = fileMatch[1];
  } else if (
    parsed.pathname === '/open' ||
    parsed.pathname === '/uc' ||
    parsed.pathname === '/file/u/0/d'
  ) {
    fileId = parsed.searchParams.get('id');
  } else {
    fileId = parsed.searchParams.get('id');
  }

  if (!fileId || !DRIVE_FILE_ID_PATTERN.test(fileId)) {
    throw new BadRequestException(
      'Could not find a Google Drive file ID in that link. Use a link like https://drive.google.com/file/d/<fileId>/view.',
    );
  }

  return {
    fileId,
    canonicalUrl: `https://drive.google.com/file/d/${fileId}/view`,
  };
}

export function validateSubmissionFile(
  meta: DriveFileMetadata,
  studentId: string,
  facultyDriveEmail: string | null,
): {
  fileStatus: AssignmentFileStatus;
  fileStatusDetail: string | null;
  extension: 'pdf' | 'zip' | null;
} {
  if (meta.trashed) {
    return {
      fileStatus: 'NEEDS_ACCESS',
      fileStatusDetail:
        'This file is in Trash on Google Drive. Restore it or submit a replacement file.',
      extension: null,
    };
  }
  if (!meta.canDownload) {
    const shareTarget = facultyDriveEmail
      ? `Share it with ${facultyDriveEmail} (Viewer with download enabled)`
      : 'Allow the course instructor Google account to view and download the file';
    return {
      fileStatus: 'NEEDS_ACCESS',
      fileStatusDetail: `Download permission is disabled or restricted. ${shareTarget}.`,
      extension: null,
    };
  }

  const mime = meta.mimeType.toLowerCase();
  if (mime.startsWith('application/vnd.google-apps.')) {
    return {
      fileStatus: 'UNSUPPORTED_FILE',
      fileStatusDetail: `Google Workspace files (${meta.mimeType}) are not accepted. Upload ${studentId}.pdf or ${studentId}.zip to Google Drive.`,
      extension: null,
    };
  }

  const isPdfMime = PDF_MIME_TYPES.has(mime);
  const isZipMime = ZIP_MIME_TYPES.has(mime);
  if (!isPdfMime && !isZipMime) {
    return {
      fileStatus: 'UNSUPPORTED_FILE',
      fileStatusDetail: `Unsupported file type (${meta.mimeType}). Only ${studentId}.pdf or ${studentId}.zip is accepted.`,
      extension: null,
    };
  }

  if (meta.size !== null && meta.size > MAX_ASSIGNMENT_FILE_BYTES) {
    return {
      fileStatus: 'UNSUPPORTED_FILE',
      fileStatusDetail: 'File exceeds the 50 MiB download limit.',
      extension: null,
    };
  }

  const expectedPdf = `${studentId}.pdf`;
  const expectedZip = `${studentId}.zip`;
  if (meta.name === expectedPdf) {
    if (!isPdfMime) {
      return {
        fileStatus: 'UNSUPPORTED_FILE',
        fileStatusDetail: `File "${meta.name}" is not a valid PDF (${meta.mimeType}).`,
        extension: null,
      };
    }
    return { fileStatus: 'READY', fileStatusDetail: null, extension: 'pdf' };
  }
  if (meta.name === expectedZip) {
    if (!isZipMime) {
      return {
        fileStatus: 'UNSUPPORTED_FILE',
        fileStatusDetail: `File "${meta.name}" is not a valid ZIP (${meta.mimeType}).`,
        extension: null,
      };
    }
    return { fileStatus: 'READY', fileStatusDetail: null, extension: 'zip' };
  }

  return {
    fileStatus: 'WRONG_FILENAME',
    fileStatusDetail: `Expected "${expectedPdf}" or "${expectedZip}", but Drive shows "${meta.name}".`,
    extension: null,
  };
}

export function verifyFileMagicBytes(
  buffer: Buffer,
  extension: 'pdf' | 'zip',
): boolean {
  if (extension === 'pdf') {
    return (
      buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    );
  }
  if (buffer.length < 4) return false;
  const sig = buffer.subarray(0, 4);
  const isLocalHeader =
    sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x03 && sig[3] === 0x04;
  const isEmptyArchive =
    sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x05 && sig[3] === 0x06;
  return isLocalHeader || isEmptyArchive;
}

export function sanitizePathSegment(value: string, fallback: string): string {
  const withoutControls = Array.from(value, (ch) =>
    ch.charCodeAt(0) < 32 ? ' ' : ch,
  ).join('');
  const cleaned = withoutControls
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}
