import type { ToolType } from './canvas-state';

export const CONTINUOUS_TOOLS: readonly ToolType[] = [
  'rectangle',
  'ellipse',
  'line',
  'arrow',
  'path',
  'text',
  'stickyNote',
  'connector',
  'eraser',
  'star',
  'triangle',
  'diamond',
  'pentagon',
  'hexagon',
  'table',
  'codeSnippet',
];

export function isCreationTool(tool: ToolType): boolean {
  return tool !== 'select';
}

export function nextToolAfterCreate(activeTool: ToolType): ToolType {
  return isCreationTool(activeTool) ? activeTool : 'select';
}

export function shouldSelectCreatedObject(activeTool: ToolType): boolean {
  // Keep object selection separate from active creation tools so repeated
  // creation does not mutate selection or switch out of the creation tool.
  return !isCreationTool(activeTool);
}

export function shouldAllowDoubleClickEdit(activeTool: ToolType): boolean {
  return activeTool === 'select';
}

export type ActiveEditorKind = 'text' | 'pad' | 'tableInsert' | null;

export function hasOpenEditor(editor: ActiveEditorKind): boolean {
  return editor !== null;
}

export type SpacePanState = {
  active: boolean;
  previousTool: ToolType | null;
};

export function startTemporarySpacePan(
  state: SpacePanState,
  currentTool: ToolType,
): SpacePanState {
  if (state.active) return state;
  return { active: true, previousTool: currentTool };
}

export function stopTemporarySpacePan(state: SpacePanState): {
  nextState: SpacePanState;
  restoredTool: ToolType | null;
} {
  if (!state.active) {
    return { nextState: state, restoredTool: null };
  }
  return {
    nextState: { active: false, previousTool: null },
    restoredTool: state.previousTool,
  };
}

const DIRECTIONAL_TYPES = new Set<string>(['line', 'arrow', 'connector']);

/**
 * Normalize drag-created bounds so non-directional shapes always carry
 * non-negative width and height while lines, arrows, and connectors preserve
 * their signed endpoint vector.
 */
export function normalizeDragBounds(
  type: string,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  if (DIRECTIONAL_TYPES.has(type)) {
    return { x, y, width, height };
  }
  return {
    x: width < 0 ? x + width : x,
    y: height < 0 ? y + height : y,
    width: Math.abs(width),
    height: Math.abs(height),
  };
}

/**
 * Normalize raw canvas-space polyline points into an object-local bounding box
 * so path objects have non-negative width/height and relative points.
 */
export function normalizePathPoints(points: { x: number; y: number }[]): {
  x: number;
  y: number;
  width: number;
  height: number;
  points: { x: number; y: number }[];
} | null {
  if (points.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    points: points.map((p) => ({ x: p.x - minX, y: p.y - minY })),
  };
}
