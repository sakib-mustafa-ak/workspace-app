import { describe, expect, it } from 'bun:test';
import {
  canvasReducer,
  initialState,
  type CanvasObject,
  type CanvasState,
  type ToolType,
} from '../../apps/web/app/workspaces/[workspaceId]/boards/[boardId]/canvas/_context/canvas-state';
import {
  CONTINUOUS_TOOLS,
  hasOpenEditor,
  isCreationTool,
  nextToolAfterCreate,
  normalizeDragBounds,
  normalizePathPoints,
  shouldAllowDoubleClickEdit,
  shouldSelectCreatedObject,
  startTemporarySpacePan,
  stopTemporarySpacePan,
} from '../../apps/web/app/workspaces/[workspaceId]/boards/[boardId]/canvas/_context/canvas-interaction';

function makeObject(id: string, type: CanvasObject['type'] = 'rectangle'): CanvasObject {
  return {
    id,
    type,
    x: 100,
    y: 120,
    width: 80,
    height: 60,
    rotation: 0,
    fill: '#ffffff',
    stroke: '#000000',
    strokeWidth: 2,
    opacity: 1,
    zIndex: 0,
  };
}

describe('continuous canvas tools', () => {
  it('keeps all creation and eraser tools active after repeated creations', () => {
    for (const tool of CONTINUOUS_TOOLS) {
      expect(isCreationTool(tool)).toBe(true);
      expect(nextToolAfterCreate(tool)).toBe(tool);
      expect(shouldSelectCreatedObject(tool)).toBe(false);
      expect(shouldAllowDoubleClickEdit(tool)).toBe(false);
    }
    expect(isCreationTool('select')).toBe(false);
    expect(shouldAllowDoubleClickEdit('select')).toBe(true);
  });

  it('keeps object selection separate from the active creation tool', () => {
    let state: CanvasState = canvasReducer(initialState, {
      type: 'SET_ACTIVE_TOOL',
      payload: 'rectangle',
    });
    const first = makeObject('rect-1', 'rectangle');
    const second = makeObject('rect-2', 'rectangle');

    state = canvasReducer(state, { type: 'ADD_OBJECT', payload: first });
    state = canvasReducer(state, { type: 'ADD_OBJECT', payload: second });

    expect(state.activeTool).toBe('rectangle');
    expect(state.objects).toHaveLength(2);
    expect(state.selectedIds).toEqual([]);

    // Explicit selection works independently without altering the active tool
    state = canvasReducer(state, { type: 'SELECT', payload: ['rect-1'] });
    expect(state.selectedIds).toEqual(['rect-1']);
    expect(state.activeTool).toBe('rectangle');
  });

  it('tracks open editors so canvas pointerdown commits/cancels before another insertion', () => {
    expect(hasOpenEditor('text')).toBe(true);
    expect(hasOpenEditor('pad')).toBe(true);
    expect(hasOpenEditor('tableInsert')).toBe(true);
    expect(hasOpenEditor(null)).toBe(false);
  });

  it('reverts in-progress interaction on Escape without deleting committed objects or polluting redo', () => {
    const committed = makeObject('committed-1', 'rectangle');
    let state: CanvasState = canvasReducer(initialState, {
      type: 'SET_ACTIVE_TOOL',
      payload: 'rectangle',
    });
    state = canvasReducer(state, { type: 'ADD_OBJECT', payload: committed });
    expect(state.objects).toHaveLength(1);
    expect(state.history.past).toHaveLength(1);

    // Simulate starting a new drag draw: SNAPSHOT + ADD_OBJECT(batch: true)
    state = canvasReducer(state, { type: 'SNAPSHOT' });
    state = canvasReducer(state, {
      type: 'ADD_OBJECT',
      payload: makeObject('in-progress', 'rectangle'),
      batch: true,
    });
    expect(state.objects).toHaveLength(2);

    // Escape cancels the in-progress draw and switches to select
    state = canvasReducer(state, { type: 'REVERT_LAST_SNAPSHOT' });
    state = canvasReducer(state, { type: 'CLEAR_SELECTION' });
    state = canvasReducer(state, { type: 'SET_ACTIVE_TOOL', payload: 'select' });

    expect(state.activeTool).toBe('select');
    expect(state.objects.map((o) => o.id)).toEqual(['committed-1']);
    expect(state.history.future).toHaveLength(0);
    expect(state.history.past).toHaveLength(1);
  });

  it('temporarily pans with Space and restores the previous tool on release or blur', () => {
    const initial = startTemporarySpacePan(
      { active: false, previousTool: null },
      'stickyNote' as ToolType,
    );
    expect(initial).toEqual({ active: true, previousTool: 'stickyNote' });

    // Key repeat should not overwrite the saved tool
    const repeated = startTemporarySpacePan(initial, 'select');
    expect(repeated).toEqual(initial);

    const released = stopTemporarySpacePan(repeated);
    expect(released.nextState).toEqual({ active: false, previousTool: null });
    expect(released.restoredTool).toBe('stickyNote');
  });

  it('preserves undo/redo and zoom-at pan coordinates', () => {
    let state: CanvasState = canvasReducer(initialState, {
      type: 'ZOOM_AT',
      payload: { scale: 2, cx: 200, cy: 150 },
    });
    expect(state.zoom).toBe(2);
    expect(state.pan).toEqual({ x: -200, y: -150 });

    const obj = makeObject('o1', 'stickyNote');
    state = canvasReducer(state, { type: 'ADD_OBJECT', payload: obj });
    expect(state.objects).toHaveLength(1);

    state = canvasReducer(state, { type: 'UNDO' });
    expect(state.objects).toHaveLength(0);

    state = canvasReducer(state, { type: 'REDO' });
    expect(state.objects).toHaveLength(1);
  });

  it('normalizes negative drag bounds for bounded shapes while keeping directional vectors for lines/arrows/connectors', () => {
    expect(normalizeDragBounds('rectangle', 200, 150, -80, -40)).toEqual({
      x: 120,
      y: 110,
      width: 80,
      height: 40,
    });
    expect(normalizeDragBounds('star', 100, 100, -50, 60)).toEqual({
      x: 50,
      y: 100,
      width: 50,
      height: 60,
    });
    expect(normalizeDragBounds('connector', 200, 150, -80, -40)).toEqual({
      x: 200,
      y: 150,
      width: -80,
      height: -40,
    });
    expect(normalizeDragBounds('arrow', 50, 50, -30, 20)).toEqual({
      x: 50,
      y: 50,
      width: -30,
      height: 20,
    });
  });

  it('normalizes multi-point pencil paths synchronously and rejects single-point taps', () => {
    expect(normalizePathPoints([])).toBeNull();
    expect(normalizePathPoints([{ x: 10, y: 20 }])).toBeNull();

    expect(
      normalizePathPoints([
        { x: 120, y: 80 },
        { x: 100, y: 110 },
        { x: 150, y: 95 },
      ]),
    ).toEqual({
      x: 100,
      y: 80,
      width: 50,
      height: 30,
      points: [
        { x: 20, y: 0 },
        { x: 0, y: 30 },
        { x: 50, y: 15 },
      ],
    });
  });

  it('remaps object IDs across current objects, selection, and undo/redo history', () => {
    const obj = makeObject('old-1', 'rectangle');
    let state: CanvasState = canvasReducer(initialState, {
      type: 'ADD_OBJECT',
      payload: obj,
    });
    state = canvasReducer(state, { type: 'SELECT', payload: ['old-1'] });
    state = canvasReducer(state, { type: 'UNDO' });
    state = canvasReducer(state, { type: 'REDO' });
    state = canvasReducer(state, {
      type: 'REPLACE_OBJECT_ID',
      payload: { oldId: 'old-1', newId: 'new-1' },
    });

    expect(state.objects.map((o) => o.id)).toEqual(['new-1']);
    expect(state.selectedIds).toEqual(['new-1']);
    expect(state.history.past[0]).toEqual([]);
    const undone = canvasReducer(state, { type: 'UNDO' });
    expect(undone.history.future[0]?.map((o) => o.id)).toEqual(['new-1']);
  });
});
