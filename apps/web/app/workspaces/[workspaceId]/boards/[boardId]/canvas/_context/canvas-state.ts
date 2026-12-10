import { createContext, useContext, type Dispatch } from 'react';

export type ToolType =
  | 'select' | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'path'
  | 'text' | 'stickyNote' | 'connector' | 'eraser'
  | 'star' | 'triangle' | 'diamond' | 'pentagon' | 'hexagon'
  | 'table' | 'codeSnippet';

export type CanvasObjectType =
  | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'path'
  | 'text' | 'stickyNote' | 'connector' | 'image'
  | 'star' | 'triangle' | 'diamond' | 'pentagon' | 'hexagon'
  | 'table' | 'codeSnippet';

export type TableData = {
  rows: number;
  cols: number;
  /** cells[row][col] — row-major text content */
  cells: string[][];
};

export type CanvasObject = {
  id: string;
  type: CanvasObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  text?: string;
  points?: { x: number; y: number }[];
  zIndex: number;
  imageData?: string;
  sourceId?: string;
  targetId?: string;
  /** table tool: rows/cols + cell contents */
  table?: TableData;
};

type CanvasHistory = { past: CanvasObject[][]; future: CanvasObject[][] };

export interface CanvasState {
  zoom: number;
  pan: { x: number; y: number };
  gridVisible: boolean;
  layersOpen: boolean;
  activeTool: ToolType;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  opacity: number;
  objects: CanvasObject[];
  selectedIds: string[];
  history: CanvasHistory;
}

export type CanvasAction =
  | { type: 'SET_ZOOM'; payload: number }
  | { type: 'ZOOM_AT'; payload: { scale: number; cx: number; cy: number } }
  | { type: 'SET_PAN'; payload: { x: number; y: number } }
  | { type: 'TOGGLE_GRID' }
  | { type: 'TOGGLE_LAYERS' }
  | { type: 'SET_ACTIVE_TOOL'; payload: ToolType }
  | { type: 'SET_FILL_COLOR'; payload: string }
  | { type: 'SET_STROKE_COLOR'; payload: string }
  | { type: 'SET_STROKE_WIDTH'; payload: number }
  | { type: 'SET_OPACITY'; payload: number }
  | { type: 'ADD_OBJECT'; payload: CanvasObject; batch?: boolean }
  | { type: 'SNAPSHOT' }
  | { type: 'LOAD_OBJECTS'; payload: CanvasObject[] }
  | { type: 'UPDATE_OBJECT'; payload: Partial<CanvasObject> & { id: string }; batch?: boolean }
  | { type: 'UPDATE_OBJECTS'; payload: Partial<CanvasObject>[]; batch?: boolean }
  | { type: 'DELETE_OBJECTS'; payload: string[]; batch?: boolean }
  | { type: 'RESIZE_OBJECT'; payload: { id: string; x: number; y: number; width: number; height: number }; batch?: boolean }
  | { type: 'SELECT'; payload: string[] }
  | { type: 'CLEAR_SELECTION' }
  | { type: 'BRING_TO_FRONT'; payload: string[] }
  | { type: 'SEND_TO_BACK'; payload: string[] }
  | { type: 'REVERT_LAST_SNAPSHOT' }
  | { type: 'REPLACE_OBJECT_ID'; payload: { oldId: string; newId: string } }
  | { type: 'UNDO' }
  | { type: 'REDO' };

function remapObjectId(obj: CanvasObject, oldId: string, newId: string): CanvasObject {
  if (obj.id !== oldId && obj.sourceId !== oldId && obj.targetId !== oldId) {
    return obj;
  }
  return {
    ...obj,
    id: obj.id === oldId ? newId : obj.id,
    sourceId: obj.sourceId === oldId ? newId : obj.sourceId,
    targetId: obj.targetId === oldId ? newId : obj.targetId,
  };
}

function captureHistory(state: CanvasState): CanvasHistory {
  return {
    past: [...(state.history.past.slice(-49) as CanvasObject[][]), state.objects],
    future: [],
  };
}

export function canvasReducer(state: CanvasState, action: CanvasAction): CanvasState {
  switch (action.type) {
    case 'SET_ZOOM':
      return { ...state, zoom: Math.min(4, Math.max(0.25, action.payload)) };
    case 'ZOOM_AT': {
      const scale = Math.min(4, Math.max(0.25, action.payload.scale));
      const { cx, cy } = action.payload;
      return {
        ...state,
        zoom: scale,
        pan: {
          x: Math.min(0, cx - (cx - state.pan.x) * (scale / state.zoom)),
          y: Math.min(0, cy - (cy - state.pan.y) * (scale / state.zoom)),
        },
      };
    }
    case 'SET_PAN':
      // Finite toward the top-left (the canvas origin can never be dragged
      // below the viewport's top-left corner) and infinite toward the
      // bottom-right (pan.x/y can grow arbitrarily negative).
      return {
        ...state,
        pan: {
          x: Math.min(0, action.payload.x),
          y: Math.min(0, action.payload.y),
        },
      };
    case 'TOGGLE_GRID':
      return { ...state, gridVisible: !state.gridVisible };
    case 'TOGGLE_LAYERS':
      return { ...state, layersOpen: !state.layersOpen };
    case 'SET_ACTIVE_TOOL':
      return { ...state, activeTool: action.payload };
    case 'SET_FILL_COLOR':
      return { ...state, fillColor: action.payload };
    case 'SET_STROKE_COLOR':
      return { ...state, strokeColor: action.payload };
    case 'SET_STROKE_WIDTH':
      return { ...state, strokeWidth: action.payload };
    case 'SET_OPACITY':
      return { ...state, opacity: action.payload };
    case 'ADD_OBJECT':
      return {
        ...state,
        objects: [...state.objects, action.payload],
        history: action.batch ? state.history : captureHistory(state),
      };
    case 'SNAPSHOT':
      return { ...state, history: captureHistory(state) };
    case 'LOAD_OBJECTS': {
      // Merge rather than replace: objects that arrived via live socket
      // events while the initial fetch was in flight must not be dropped.
      // Server payload wins for ids that exist in both.
      const merged = [...state.objects];
      for (const o of action.payload) {
        const idx = merged.findIndex((m) => m.id === o.id);
        if (idx === -1) merged.push(o);
        else merged[idx] = o;
      }
      return {
        ...state,
        objects: merged,
        selectedIds: [],
        history: { past: [], future: [] },
      };
    }
    case 'UPDATE_OBJECT': {
      const exists = state.objects.some(o => o.id === action.payload.id);
      // Live socket updates can arrive for an object we have not seen yet
      // (e.g. a collaborator's in-progress stroke broadcast as object:updated
      // before its final object:created). Treat an update for an unknown id
      // as a create so real-time strokes appear immediately.
      const nextObjects = exists
        ? state.objects.map(o => o.id === action.payload.id ? { ...o, ...action.payload } : o)
        : [...state.objects, action.payload as CanvasObject];
      return {
        ...state,
        objects: nextObjects,
        history: action.batch ? state.history : captureHistory(state),
      };
    }
    case 'UPDATE_OBJECTS': {
      const updateMap = new Map(action.payload.map(u => [u.id, u]));
      return {
        ...state,
        objects: state.objects.map(o => updateMap.has(o.id) ? { ...o, ...updateMap.get(o.id) } : o),
        history: action.batch ? state.history : captureHistory(state),
      };
    }
    case 'DELETE_OBJECTS':
      return {
        ...state,
        objects: state.objects.filter(o => !action.payload.includes(o.id)),
        selectedIds: state.selectedIds.filter(id => !action.payload.includes(id)),
        history: action.batch ? state.history : captureHistory(state),
      };
    case 'RESIZE_OBJECT':
      return {
        ...state,
        objects: state.objects.map(o =>
          o.id === action.payload.id ? { ...o, x: action.payload.x, y: action.payload.y, width: action.payload.width, height: action.payload.height } : o
        ),
        history: action.batch ? state.history : captureHistory(state),
      };
    case 'SELECT':
      return { ...state, selectedIds: action.payload };
    case 'CLEAR_SELECTION':
      return { ...state, selectedIds: [] };
    case 'BRING_TO_FRONT':
      return {
        ...state,
        objects: state.objects.map(o =>
          action.payload.includes(o.id) ? { ...o, zIndex: Math.max(...state.objects.map(x => x.zIndex)) + 1 } : o
        ),
        history: captureHistory(state),
      };
    case 'SEND_TO_BACK':
      return {
        ...state,
        objects: state.objects.map(o =>
          action.payload.includes(o.id) ? { ...o, zIndex: Math.min(...state.objects.map(x => x.zIndex)) - 1 } : o
        ),
        history: captureHistory(state),
      };
    case 'REVERT_LAST_SNAPSHOT': {
      if (state.history.past.length === 0) return state;
      const prev = state.history.past[state.history.past.length - 1];
      if (!prev) return state;
      return {
        ...state,
        objects: prev,
        history: {
          past: state.history.past.slice(0, -1) as CanvasObject[][],
          future: state.history.future,
        },
      };
    }
    case 'UNDO': {
      if (state.history.past.length === 0) return state;
      const prev = state.history.past[state.history.past.length - 1];
      if (!prev) return state;
      return {
        ...state,
        objects: prev,
        history: {
          past: state.history.past.slice(0, -1) as CanvasObject[][],
          future: [state.objects, ...state.history.future],
        },
      };
    }
    case 'REDO': {
      if (state.history.future.length === 0) return state;
      const next = state.history.future[0];
      if (!next) return state;
      return {
        ...state,
        objects: next,
        history: {
          past: [...state.history.past, state.objects],
          future: state.history.future.slice(1) as CanvasObject[][],
        },
      };
    }
    case 'REPLACE_OBJECT_ID': {
      const { oldId, newId } = action.payload;
      const remapList = (list: CanvasObject[]) =>
        list.map((o) => remapObjectId(o, oldId, newId));
      return {
        ...state,
        objects: remapList(state.objects),
        selectedIds: state.selectedIds.map((id) => (id === oldId ? newId : id)),
        history: {
          past: state.history.past.map(remapList),
          future: state.history.future.map(remapList),
        },
      };
    }
    default:
      return state;
  }
}

export const initialState: CanvasState = {
  zoom: 1,
  pan: { x: 0, y: 0 },
  gridVisible: true,
  layersOpen: false,
  activeTool: 'select',
  fillColor: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 2,
  opacity: 100,
  objects: [],
  selectedIds: [],
  history: { past: [], future: [] },
};

export const CanvasContext = createContext<{
  state: CanvasState;
  dispatch: Dispatch<CanvasAction>;
} | null>(null);

export function useCanvas() {
  const ctx = useContext(CanvasContext);
  if (!ctx) throw new Error('useCanvas must be used within CanvasProvider');
  return ctx;
}
