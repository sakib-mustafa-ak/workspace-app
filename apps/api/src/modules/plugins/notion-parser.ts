import {
  BOARD_DESCRIPTION_MAX_LENGTH,
  BOARD_NAME_MAX_LENGTH,
  COLUMN_NAME_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  type TaskStatus,
} from '@repo/database';

const CHECKLIST_ITEM_MAX_LENGTH = 4096;
const DEFAULT_COLUMN_NAME = 'Imported';

export type NotionRichTextItem = {
  plain_text?: string;
  text?: { content?: string };
};

export type NotionPropertyValue = {
  type?: string;
  title?: NotionRichTextItem[];
  rich_text?: NotionRichTextItem[];
  status?: { name?: string } | null;
  select?: { name?: string } | null;
  date?: { start?: string | null } | null;
  checkbox?: boolean;
};

export type NotionBlock = {
  id?: string;
  type?: string;
  has_children?: boolean;
  paragraph?: { rich_text?: NotionRichTextItem[] };
  heading_1?: { rich_text?: NotionRichTextItem[] };
  heading_2?: { rich_text?: NotionRichTextItem[] };
  heading_3?: { rich_text?: NotionRichTextItem[] };
  bulleted_list_item?: { rich_text?: NotionRichTextItem[] };
  numbered_list_item?: { rich_text?: NotionRichTextItem[] };
  to_do?: { rich_text?: NotionRichTextItem[]; checked?: boolean };
  toggle?: { rich_text?: NotionRichTextItem[] };
  quote?: { rich_text?: NotionRichTextItem[] };
  callout?: { rich_text?: NotionRichTextItem[] };
  code?: { rich_text?: NotionRichTextItem[] };
};

export type NotionDatabaseObject = {
  id: string;
  title?: NotionRichTextItem[];
  description?: NotionRichTextItem[];
  properties?: Record<
    string,
    {
      id?: string;
      name?: string;
      type?: string;
      status?: { options?: Array<{ name?: string }> };
      select?: { options?: Array<{ name?: string }> };
    }
  >;
};

export type NotionPageObject = {
  id: string;
  url?: string;
  last_edited_time?: string;
  properties?: Record<string, NotionPropertyValue>;
};

export type NotionFetchedDatabase = {
  sourceType: 'database';
  sourceId: string;
  database: NotionDatabaseObject;
  items: Array<{
    page: NotionPageObject;
    blocks: NotionBlock[];
  }>;
  truncated: boolean;
  truncationReason?: string;
};

export type NotionFetchedPage = {
  sourceType: 'page';
  sourceId: string;
  page: NotionPageObject;
  blocks: NotionBlock[];
  truncated: boolean;
  truncationReason?: string;
};

export type NotionFetchedSource = NotionFetchedDatabase | NotionFetchedPage;

export type NotionUnsupportedBlockSummary = {
  type: string;
  count: number;
};

export type ParsedNotionChecklistItem = {
  text: string;
  completed: boolean;
};

export type ParsedNotionTask = {
  title: string;
  description: string | null;
  status: TaskStatus;
  dueDate: string | null;
  items: ParsedNotionChecklistItem[];
};

export type ParsedNotionColumn = {
  name: string;
  cards: ParsedNotionTask[];
};

export type NotionDuplicateWarning = {
  alreadyImported: boolean;
  previousImportCount: number;
  lastImportedAt: string | null;
  lastBoardId: string | null;
};

export type NotionImportPreview = {
  sourceId: string;
  sourceType: 'database' | 'page';
  name: string;
  description: string | null;
  lists: Array<{ name: string; cards: number }>;
  cardCount: number;
  checklistItemCount: number;
  unsupportedBlocks: NotionUnsupportedBlockSummary[];
  truncated: boolean;
  truncationReason?: string;
  warnings: string[];
  duplicateWarning?: NotionDuplicateWarning;
};

export type ParsedNotionSource = {
  name: string;
  description: string | null;
  columns: ParsedNotionColumn[];
  preview: NotionImportPreview;
};

const SCRIPT_OR_STYLE_BLOCK_RE =
  /<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z!/?][^>]*>/g;

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x20 && code !== 0x7f) ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d
    ) {
      out += value[i];
    }
  }
  return out;
}

/**
 * Strips script/HTML tags and control characters into inert plain text.
 * Never trusts or passes through raw HTML/script markup.
 */
export function sanitizePlainText(value: string, maxLength?: number): string {
  const withoutBlocks = stripControlChars(value)
    .replace(/\r\n?/g, '\n')
    .replace(SCRIPT_OR_STYLE_BLOCK_RE, ' ');
  const withoutTags = withoutBlocks
    .replace(HTML_TAG_RE, '')
    .replace(/[<>]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!maxLength || withoutTags.length <= maxLength) {
    return withoutTags;
  }
  return withoutTags.slice(0, maxLength).trim();
}

export function extractRichText(
  richText?: NotionRichTextItem[],
  maxLength?: number,
): string {
  if (!Array.isArray(richText) || richText.length === 0) return '';
  const combined = richText
    .map((item) => item?.plain_text ?? item?.text?.content ?? '')
    .join('');
  return sanitizePlainText(combined, maxLength);
}

export function extractPageTitle(
  page: NotionPageObject,
  fallback = 'Untitled',
  maxLength = TASK_TITLE_MAX_LENGTH,
): string {
  const props = page.properties ?? {};
  for (const prop of Object.values(props)) {
    if (prop?.type === 'title') {
      const text = extractRichText(prop.title, maxLength);
      if (text) return text;
    }
  }
  return fallback;
}

function mapStatusFromColumnName(name: string): TaskStatus {
  const normalized = name.trim().toLowerCase();
  if (/done|complete|completed|finished|shipped|closed/.test(normalized)) {
    return 'DONE';
  }
  if (/in[\s_-]*progress|doing|active|working/.test(normalized)) {
    return 'IN_PROGRESS';
  }
  if (/review|qa|testing/.test(normalized)) {
    return 'IN_REVIEW';
  }
  if (/backlog|icebox/.test(normalized)) {
    return 'BACKLOG';
  }
  if (/cancel/.test(normalized)) {
    return 'CANCELLED';
  }
  return 'TODO';
}

function parseIsoDueDate(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function recordUnsupported(
  counts: Map<string, number>,
  blockType: string | undefined,
) {
  const key = sanitizePlainText(blockType || 'unknown', 64) || 'unknown';
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function toUnsupportedList(
  counts: Map<string, number>,
): NotionUnsupportedBlockSummary[] {
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, count]) => ({ type, count }));
}

function appendDescription(
  current: string | null,
  addition: string,
): string | null {
  const clean = sanitizePlainText(addition, TASK_DESCRIPTION_MAX_LENGTH);
  if (!clean) return current;
  if (!current) return clean;
  const joined = `${current}\n${clean}`;
  return joined.length > TASK_DESCRIPTION_MAX_LENGTH
    ? joined.slice(0, TASK_DESCRIPTION_MAX_LENGTH).trim()
    : joined;
}

function extractBlockText(block: NotionBlock): string {
  switch (block.type) {
    case 'paragraph':
      return extractRichText(block.paragraph?.rich_text);
    case 'heading_1':
      return extractRichText(block.heading_1?.rich_text);
    case 'heading_2':
      return extractRichText(block.heading_2?.rich_text);
    case 'heading_3':
      return extractRichText(block.heading_3?.rich_text);
    case 'bulleted_list_item':
      return extractRichText(block.bulleted_list_item?.rich_text);
    case 'numbered_list_item':
      return extractRichText(block.numbered_list_item?.rich_text);
    case 'toggle':
      return extractRichText(block.toggle?.rich_text);
    case 'quote':
      return extractRichText(block.quote?.rich_text);
    case 'callout':
      return extractRichText(block.callout?.rich_text);
    case 'code':
      return extractRichText(block.code?.rich_text);
    default:
      return '';
  }
}

const CONTAINER_ONLY_BLOCKS = new Set([
  'column_list',
  'column',
  'synced_block',
]);

function extractDatabaseCardDetails(
  page: NotionPageObject,
  blocks: NotionBlock[],
  unsupportedCounts: Map<string, number>,
): { description: string | null; items: ParsedNotionChecklistItem[] } {
  let description: string | null = null;
  const items: ParsedNotionChecklistItem[] = [];

  for (const prop of Object.values(page.properties ?? {})) {
    if (prop?.type === 'rich_text') {
      const text = extractRichText(prop.rich_text, TASK_DESCRIPTION_MAX_LENGTH);
      if (text) description = appendDescription(description, text);
    }
  }

  for (const block of blocks) {
    if (!block?.type) continue;
    if (block.type === 'to_do') {
      const text = extractRichText(
        block.to_do?.rich_text,
        CHECKLIST_ITEM_MAX_LENGTH,
      );
      if (text) {
        items.push({
          text,
          completed: Boolean(block.to_do?.checked),
        });
      }
      continue;
    }
    if (
      block.type === 'paragraph' ||
      block.type === 'heading_1' ||
      block.type === 'heading_2' ||
      block.type === 'heading_3' ||
      block.type === 'bulleted_list_item' ||
      block.type === 'numbered_list_item' ||
      block.type === 'toggle' ||
      block.type === 'quote' ||
      block.type === 'callout' ||
      block.type === 'code'
    ) {
      const text = extractBlockText(block);
      if (text) {
        const line =
          block.type === 'bulleted_list_item' ||
          block.type === 'numbered_list_item'
            ? `- ${text}`
            : text;
        description = appendDescription(description, line);
      }
      continue;
    }
    if (block.type === 'divider') {
      continue;
    }
    recordUnsupported(unsupportedCounts, block.type);
  }

  return { description, items };
}

function parseDatabase(source: NotionFetchedDatabase): ParsedNotionSource {
  const unsupportedCounts = new Map<string, number>();
  const dbName =
    extractRichText(source.database.title, BOARD_NAME_MAX_LENGTH) ||
    'Notion Database Import';
  const dbDescription =
    extractRichText(
      source.database.description,
      BOARD_DESCRIPTION_MAX_LENGTH,
    ) || null;

  const properties = source.database.properties ?? {};
  const groupingEntry =
    Object.entries(properties).find(([, def]) => def?.type === 'status') ??
    Object.entries(properties).find(([, def]) => def?.type === 'select');
  const groupingPropName = groupingEntry?.[0] ?? null;
  const groupingPropType = groupingEntry?.[1]?.type ?? null;

  const columnsByName = new Map<string, ParsedNotionColumn>();
  const ensureColumn = (rawName: string): ParsedNotionColumn => {
    const clean =
      sanitizePlainText(rawName, COLUMN_NAME_MAX_LENGTH) || DEFAULT_COLUMN_NAME;
    const existing = columnsByName.get(clean);
    if (existing) return existing;
    const created: ParsedNotionColumn = { name: clean, cards: [] };
    columnsByName.set(clean, created);
    return created;
  };

  if (groupingEntry) {
    const options =
      groupingPropType === 'status'
        ? groupingEntry[1]?.status?.options
        : groupingEntry[1]?.select?.options;
    for (const opt of options ?? []) {
      if (opt?.name) ensureColumn(opt.name);
    }
  }

  for (const { page, blocks } of source.items) {
    const props = page.properties ?? {};
    let columnName = DEFAULT_COLUMN_NAME;
    if (groupingPropName && props[groupingPropName]) {
      const prop = props[groupingPropName];
      const rawGroup =
        prop?.type === 'status'
          ? prop.status?.name
          : prop?.type === 'select'
            ? prop.select?.name
            : undefined;
      if (rawGroup) {
        columnName =
          sanitizePlainText(rawGroup, COLUMN_NAME_MAX_LENGTH) ||
          DEFAULT_COLUMN_NAME;
      }
    } else if (!groupingPropName) {
      const fallbackProp = Object.values(props).find(
        (p) =>
          (p?.type === 'status' && p.status?.name) ||
          (p?.type === 'select' && p.select?.name),
      );
      const rawGroup =
        fallbackProp?.type === 'status'
          ? fallbackProp.status?.name
          : fallbackProp?.select?.name;
      if (rawGroup) {
        columnName =
          sanitizePlainText(rawGroup, COLUMN_NAME_MAX_LENGTH) ||
          DEFAULT_COLUMN_NAME;
      }
    }

    const column = ensureColumn(columnName);
    const title = extractPageTitle(page, 'Untitled', TASK_TITLE_MAX_LENGTH);
    const dueProp = Object.values(props).find(
      (p) => p?.type === 'date' && p.date?.start,
    );
    const dueDate = parseIsoDueDate(dueProp?.date?.start);
    const { description, items } = extractDatabaseCardDetails(
      page,
      blocks,
      unsupportedCounts,
    );

    column.cards.push({
      title,
      description,
      status: mapStatusFromColumnName(column.name),
      dueDate,
      items,
    });
  }

  if (columnsByName.size === 0) {
    ensureColumn(DEFAULT_COLUMN_NAME);
  }

  const columns = [...columnsByName.values()];
  return buildResult(
    source.sourceId,
    'database',
    dbName,
    dbDescription,
    columns,
    toUnsupportedList(unsupportedCounts),
    source.truncated,
    source.truncationReason,
  );
}

function splitTitleAndDescription(text: string): {
  title: string;
  description: string | null;
} {
  const lines = text.split('\n');
  const firstLine = lines[0]?.trim() || '';
  if (firstLine.length <= TASK_TITLE_MAX_LENGTH && lines.length === 1) {
    return {
      title: firstLine || 'Untitled',
      description: null,
    };
  }
  const title =
    firstLine.slice(0, TASK_TITLE_MAX_LENGTH).trim() ||
    text.slice(0, TASK_TITLE_MAX_LENGTH).trim() ||
    'Untitled';
  const rest =
    lines.length > 1
      ? sanitizePlainText(text, TASK_DESCRIPTION_MAX_LENGTH)
      : text.length > TASK_TITLE_MAX_LENGTH
        ? sanitizePlainText(text, TASK_DESCRIPTION_MAX_LENGTH)
        : null;
  return { title, description: rest || null };
}

function parsePage(source: NotionFetchedPage): ParsedNotionSource {
  const unsupportedCounts = new Map<string, number>();
  const boardName =
    extractPageTitle(
      source.page,
      'Notion Page Import',
      BOARD_NAME_MAX_LENGTH,
    ) || 'Notion Page Import';

  const columns: ParsedNotionColumn[] = [];
  let currentColumn: ParsedNotionColumn | null = null;
  let currentTask: ParsedNotionTask | null = null;
  let taskOwnedByHeading3 = false;

  const ensureCurrentColumn = (): ParsedNotionColumn => {
    if (!currentColumn) {
      currentColumn = { name: DEFAULT_COLUMN_NAME, cards: [] };
      columns.push(currentColumn);
    }
    return currentColumn;
  };

  for (const block of source.blocks) {
    const type = block?.type;
    if (!type) continue;

    if (type === 'heading_1' || type === 'heading_2') {
      const heading = sanitizePlainText(
        extractBlockText(block),
        COLUMN_NAME_MAX_LENGTH,
      );
      if (heading) {
        currentColumn = { name: heading, cards: [] };
        columns.push(currentColumn);
        currentTask = null;
        taskOwnedByHeading3 = false;
      }
      continue;
    }

    if (type === 'heading_3') {
      const title = sanitizePlainText(
        extractBlockText(block),
        TASK_TITLE_MAX_LENGTH,
      );
      if (title) {
        const col = ensureCurrentColumn();
        currentTask = {
          title,
          description: null,
          status: mapStatusFromColumnName(col.name),
          dueDate: null,
          items: [],
        };
        col.cards.push(currentTask);
        taskOwnedByHeading3 = true;
      }
      continue;
    }

    if (type === 'bulleted_list_item' || type === 'numbered_list_item') {
      const text = extractBlockText(block);
      if (text) {
        const col = ensureCurrentColumn();
        const { title, description } = splitTitleAndDescription(text);
        currentTask = {
          title,
          description,
          status: mapStatusFromColumnName(col.name),
          dueDate: null,
          items: [],
        };
        col.cards.push(currentTask);
        taskOwnedByHeading3 = false;
      }
      continue;
    }

    if (
      type === 'paragraph' ||
      type === 'toggle' ||
      type === 'quote' ||
      type === 'callout' ||
      type === 'code'
    ) {
      const text = extractBlockText(block);
      if (text) {
        const col = ensureCurrentColumn();
        if (currentTask && taskOwnedByHeading3) {
          currentTask.description = appendDescription(
            currentTask.description,
            text,
          );
        } else {
          const { title, description } = splitTitleAndDescription(text);
          currentTask = {
            title,
            description,
            status: mapStatusFromColumnName(col.name),
            dueDate: null,
            items: [],
          };
          col.cards.push(currentTask);
          taskOwnedByHeading3 = false;
        }
      }
      continue;
    }

    if (type === 'to_do') {
      const text = extractRichText(
        block.to_do?.rich_text,
        CHECKLIST_ITEM_MAX_LENGTH,
      );
      if (text) {
        const col = ensureCurrentColumn();
        if (!currentTask) {
          currentTask = {
            title: col.name === DEFAULT_COLUMN_NAME ? 'Checklist' : col.name,
            description: null,
            status: mapStatusFromColumnName(col.name),
            dueDate: null,
            items: [],
          };
          col.cards.push(currentTask);
          taskOwnedByHeading3 = false;
        }
        currentTask.items.push({
          text,
          completed: Boolean(block.to_do?.checked),
        });
      }
      continue;
    }

    if (type === 'divider') {
      continue;
    }

    if (CONTAINER_ONLY_BLOCKS.has(type)) {
      if (type === 'synced_block') {
        recordUnsupported(unsupportedCounts, type);
      }
      continue;
    }

    recordUnsupported(unsupportedCounts, type);
  }

  if (columns.length === 0) {
    columns.push({ name: DEFAULT_COLUMN_NAME, cards: [] });
  }

  return buildResult(
    source.sourceId,
    'page',
    boardName,
    null,
    columns,
    toUnsupportedList(unsupportedCounts),
    source.truncated,
    source.truncationReason,
  );
}

function buildResult(
  sourceId: string,
  sourceType: 'database' | 'page',
  name: string,
  description: string | null,
  columns: ParsedNotionColumn[],
  unsupportedBlocks: NotionUnsupportedBlockSummary[],
  truncated: boolean,
  truncationReason?: string,
): ParsedNotionSource {
  const cardCount = columns.reduce((sum, col) => sum + col.cards.length, 0);
  const checklistItemCount = columns.reduce(
    (sum, col) =>
      sum + col.cards.reduce((inner, card) => inner + card.items.length, 0),
    0,
  );
  const warnings: string[] = [
    'Imported content is converted to inert plain text; scripts, HTML, and external file attachments are not executed or downloaded.',
  ];
  if (unsupportedBlocks.length > 0) {
    warnings.push(
      `Skipped unsupported Notion blocks: ${unsupportedBlocks
        .map((b) => `${b.type} (${b.count})`)
        .join(', ')}.`,
    );
  }
  if (truncated) {
    warnings.push(
      truncationReason ??
        'Import output was truncated to stay within workspace import limits.',
    );
  }

  return {
    name,
    description,
    columns,
    preview: {
      sourceId,
      sourceType,
      name,
      description,
      lists: columns.map((col) => ({
        name: col.name,
        cards: col.cards.length,
      })),
      cardCount,
      checklistItemCount,
      unsupportedBlocks,
      truncated,
      ...(truncationReason ? { truncationReason } : {}),
      warnings,
    },
  };
}

export function parseNotionSource(
  source: NotionFetchedSource,
): ParsedNotionSource {
  if (source.sourceType === 'database') {
    return parseDatabase(source);
  }
  return parsePage(source);
}
