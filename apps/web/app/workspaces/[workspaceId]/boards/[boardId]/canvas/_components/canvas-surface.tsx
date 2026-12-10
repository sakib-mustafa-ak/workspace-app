'use client';

import { useRef, useEffect, useCallback, useState } from 'react';
import { useCanvas, type ToolType, type CanvasObject } from '../_context/canvas-state';
import {
  startTemporarySpacePan,
  stopTemporarySpacePan,
  shouldAllowDoubleClickEdit,
  normalizeDragBounds,
  normalizePathPoints,
  type SpacePanState,
} from '../_context/canvas-interaction';
import { useCanvasSync } from '../_context/canvas-sync';
import { getStoredUser } from '@/lib/auth';
import { renderFrame, renderObject } from './canvas-renderer';
import { hitTest, hitTestHandle, handleResize } from './selection-manager';
import { ContextMenu } from './context-menu';
import { LayerPanel } from './layer-panel';

export function CanvasSurface() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const { state, dispatch } = useCanvas();
  const { persistCreate, persistUpdate, persistUpdateMany, persistDelete, syncSnapshot, remoteCursors, emitCursor, objectLocks, requestLock, releaseLock, broadcastObjectUpdate } =
    useCanvasSync();

  const drawingRef = useRef<string | null>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const panningRef = useRef(false);
  const panOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const spaceRef = useRef(false);
  const spacePanRef = useRef<SpacePanState>({ active: false, previousTool: null });
  const [spacePanning, setSpacePanning] = useState(false);

  const dragMode = useRef<'none' | 'draw' | 'move' | 'resize' | 'eraser'>('none');
  const resizeHandle = useRef<string | null>(null);
  const resizeIdRef = useRef<string | null>(null);
  const moveIdsRef = useRef<string[]>([]);
  const moveStartRef = useRef<{ x: number; y: number } | null>(null);
  const selectedSnapshot = useRef<Map<string, { x: number; y: number }>>(new Map());
  const dragFlushRef = useRef<number | null>(null);
  const dragWorkRef = useRef<(() => void) | null>(null);
  const strokeBufferRef = useRef<{ x: number; y: number }[]>([]);
  const dragStatsRef = useRef({ events: 0, frames: 0 });
  const livePaintRef = useRef<number | null>(null);
  const liveDrawRef = useRef<{ id: string; type: CanvasObject['type']; from: { x: number; y: number }; to: { x: number; y: number } } | null>(null);
  const eraserRef = useRef<Set<string>>(new Set());
  const activeDrawObjRef = useRef<CanvasObject | null>(null);
  const activeDrawEndRef = useRef<{ x: number; y: number } | null>(null);
  const activePathPointsRef = useRef<{ x: number; y: number }[]>([]);
  const activeMoveUpdatesRef = useRef<{ id: string; x: number; y: number }[] | null>(null);
  const activeResizeResultRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const preDragObjectsRef = useRef<CanvasObject[]>([]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [editingText, setEditingText] = useState<{ id: string; text: string } | null>(null);
  const editingTextRef = useRef<{ id: string; text: string } | null>(null);
  editingTextRef.current = editingText;
  const updateEditingText = useCallback(
    (updater: ((prev: { id: string; text: string } | null) => { id: string; text: string } | null) | { id: string; text: string } | null) => {
      const next = typeof updater === 'function' ? updater(editingTextRef.current) : updater;
      editingTextRef.current = next;
      setEditingText(next);
    },
    [],
  );
  // Editing state for table / codeSnippet pads: tab-separated cells per row.
  // Tables also track rows/cols so the user can grow/shrink the grid.
  const [editingPad, setEditingPad] = useState<{
    id: string;
    value: string;
    rows: number;
    cols: number;
  } | null>(null);
  const editingPadRef = useRef<{
    id: string;
    value: string;
    rows: number;
    cols: number;
  } | null>(null);
  editingPadRef.current = editingPad;
  const updateEditingPad = useCallback(
    (
      updater:
        | ((prev: { id: string; value: string; rows: number; cols: number } | null) => { id: string; value: string; rows: number; cols: number } | null)
        | { id: string; value: string; rows: number; cols: number }
        | null,
    ) => {
      const next = typeof updater === 'function' ? updater(editingPadRef.current) : updater;
      editingPadRef.current = next;
      setEditingPad(next);
    },
    [],
  );
  // Insert-table dialog: canvas position + chosen grid size.
  const [tableInsert, setTableInsert] = useState<{
    x: number;
    y: number;
    rows: number;
    cols: number;
  } | null>(null);
  const tableInsertRef = useRef<{
    x: number;
    y: number;
    rows: number;
    cols: number;
  } | null>(null);
  tableInsertRef.current = tableInsert;
  const updateTableInsert = useCallback(
    (
      updater:
        | ((prev: { x: number; y: number; rows: number; cols: number } | null) => { x: number; y: number; rows: number; cols: number } | null)
        | { x: number; y: number; rows: number; cols: number }
        | null,
    ) => {
      const next = typeof updater === 'function' ? updater(tableInsertRef.current) : updater;
      tableInsertRef.current = next;
      setTableInsert(next);
    },
    [],
  );

  const lockedObjectIds = useRef(new Set<string>());
  lockedObjectIds.current = new Set(
    [...objectLocks.entries()]
      .filter(([, lock]) => lock.userId !== getStoredUser()?.id)
      .map(([id]) => id),
  );

  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const openPicker = () => fileInputRef.current?.click();
    window.addEventListener('canvas:upload-image', openPicker);
    return () => window.removeEventListener('canvas:upload-image', openPicker);
  }, []);

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const img = new Image();
      img.onload = () => {
        const pos = screenToCanvas(
          (containerRef.current?.clientWidth || 400) / 2,
          (containerRef.current?.clientHeight || 300) / 2,
        );
        const newObj: CanvasObject = {
          id: crypto.randomUUID(),
          type: 'image',
          x: pos.x - img.width / 2 / state.zoom,
          y: pos.y - img.height / 2 / state.zoom,
          width: img.width / state.zoom,
          height: img.height / state.zoom,
          rotation: 0,
          fill: '#ffffff',
          stroke: '#000000',
          strokeWidth: 0,
          opacity: 1,
          imageData: dataUrl,
          zIndex: state.objects.length,
        };
        dispatch({ type: 'ADD_OBJECT', payload: newObj });
        dispatch({ type: 'SELECT', payload: [newObj.id] });
        void persistCreate(newObj);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  function handleDoubleClick(e: React.MouseEvent) {
    if (!shouldAllowDoubleClickEdit(stateRef.current.activeTool)) return;
    if (editingTextRef.current || editingPadRef.current || tableInsertRef.current) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const pos = screenToCanvas(sx, sy);

    const sorted = [...state.objects].sort((a, b) => b.zIndex - a.zIndex);
    for (const obj of sorted) {
      if (lockedObjectIds.current.has(obj.id)) continue;
      if (!hitTest(pos, obj, state.zoom)) continue;
      if (obj.type === 'text' || obj.type === 'stickyNote') {
        startTextEdit(obj.id);
        return;
      }
      if (obj.type === 'table') {
        const t = obj.table ?? { rows: 3, cols: 3, cells: [['', '', ''], ['', '', ''], ['', '', '']] };
        const grid = t.cells.map((row) => row.join('\t')).join('\n');
        updateEditingPad({ id: obj.id, value: grid, rows: t.rows, cols: t.cols });
        requestLock(obj.id);
        return;
      }
      if (obj.type === 'codeSnippet') {
        updateEditingPad({ id: obj.id, value: obj.text || '', rows: 1, cols: 1 });
        requestLock(obj.id);
        return;
      }
    }
  }

  function handlePadCommit() {
    const pad = editingPadRef.current;
    if (!pad) return;
    updateEditingPad(null);
    const obj = stateRef.current.objects.find(o => o.id === pad.id);
    if (obj) {
      if (obj.type === 'table') {
        // Build rows from the textarea (one line per row, cells tab-separated),
        // then pad/trim to the user-chosen rows/cols.
        const typed = pad.value.split('\n').map((r) => r.split('\t'));
        const cells: string[][] = [];
        for (let r = 0; r < pad.rows; r++) {
          const src = typed[r] ?? [];
          const row: string[] = [];
          for (let c = 0; c < pad.cols; c++) row.push(src[c] ?? '');
          cells.push(row);
        }
        const table = { rows: pad.rows, cols: pad.cols, cells };
        const prevGrid = (obj.table?.cells ?? []).map((row) => row.join('\t')).join('\n');
        const nextGrid = cells.map((row) => row.join('\t')).join('\n');
        if (prevGrid !== nextGrid || obj.table?.rows !== pad.rows || obj.table?.cols !== pad.cols) {
          dispatch({ type: 'UPDATE_OBJECT', payload: { id: obj.id, table } });
          void persistUpdate({ ...obj, table });
        }
      } else if ((obj.text ?? '') !== pad.value) {
        dispatch({ type: 'UPDATE_OBJECT', payload: { id: obj.id, text: pad.value } });
        void persistUpdate({ ...obj, text: pad.value });
      }
    }
    releaseLock(pad.id);
  }

  const handlePadCancel = useCallback(() => {
    const pad = editingPadRef.current;
    if (!pad) return;
    updateEditingPad(null);
    releaseLock(pad.id);
  }, [releaseLock, updateEditingPad]);

  function handleTableInsert() {
    const pending = tableInsertRef.current;
    if (!pending) return;
    const { x, y, rows, cols } = pending;
    const cells = Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => ''),
    );
    const newObj: CanvasObject = {
      id: crypto.randomUUID(),
      type: 'table',
      x,
      y,
      width: 240,
      height: 140,
      rotation: 0,
      fill: state.fillColor,
      stroke: state.strokeColor,
      strokeWidth: state.strokeWidth,
      opacity: state.opacity / 100,
      zIndex: state.objects.length,
      table: { rows, cols, cells },
    };
    updateTableInsert(null);
    dispatch({ type: 'ADD_OBJECT', payload: newObj });
    void persistCreate(newObj);
    const grid = cells.map((row) => row.join('\t')).join('\n');
    updateEditingPad({ id: newObj.id, value: grid, rows, cols });
    requestLock(newObj.id);
  }

  function handleTextEditCommit() {
    const currentText = editingTextRef.current;
    if (!currentText) return;
    updateEditingText(null);
    const obj = stateRef.current.objects.find(o => o.id === currentText.id);
    if (obj && (obj.text ?? '') !== currentText.text) {
      dispatch({ type: 'UPDATE_OBJECT', payload: { id: currentText.id, text: currentText.text } });
      void persistUpdate({ ...obj, text: currentText.text });
    }
    releaseLock(currentText.id);
  }

  const handleTextEditCancel = useCallback(() => {
    const currentText = editingTextRef.current;
    if (!currentText) return;
    updateEditingText(null);
    releaseLock(currentText.id);
  }, [releaseLock, updateEditingText]);

  function startTextEdit(id: string, fallbackObj?: CanvasObject) {
    const obj = stateRef.current.objects.find(o => o.id === id) ?? fallbackObj;
    if (!obj) return;
    const baked = (obj.type === 'text' && obj.text === 'Text') || (obj.type === 'stickyNote' && obj.text === 'Note');
    updateEditingText({ id, text: baked ? '' : (obj.text || '') });
    requestLock(id);
  }

  function startCodeEdit(id: string, fallbackObj?: CanvasObject) {
    const obj = stateRef.current.objects.find(o => o.id === id) ?? fallbackObj;
    if (!obj) return;
    updateEditingPad({ id, value: obj.text || '', rows: 1, cols: 1 });
    requestLock(id);
  }

  useEffect(() => {
    const cvs = canvasRef.current;
    const container = containerRef.current;
    if (!cvs || !container) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w !== cvs.width || h !== cvs.height) {
        cvs.width = w;
        cvs.height = h;
      }
      renderFrame(ctx, state, () => {
        if (!canvasRef.current) return;
        requestAnimationFrame(() => renderFrame(ctx, stateRef.current));
      });
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [state]);

  const screenToCanvas = useCallback(
    (sx: number, sy: number) => ({
      x: (sx - state.pan.x) / state.zoom,
      y: (sy - state.pan.y) / state.zoom,
    }),
    [state.pan, state.zoom],
  );

  function handleContextMenu(e: React.MouseEvent) {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY });
  }

  function handlePointerDown(e: React.PointerEvent) {
    if (e.button === 1 || spaceRef.current) {
      const rect = canvasRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch { /* already captured or inactive */ }
      panningRef.current = true;
      panOriginRef.current = { x: sx - state.pan.x, y: sy - state.pan.y };
      containerRef.current?.classList.add('cursor-grabbing');
      return;
    }

    // Commit or cancel any active editor before starting a new canvas action.
    if (editingTextRef.current) {
      handleTextEditCommit();
      return;
    }
    if (editingPadRef.current) {
      handlePadCommit();
      return;
    }
    if (tableInsertRef.current) {
      updateTableInsert(null);
      return;
    }

    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch { /* already captured or inactive */ }

    const pos = screenToCanvas(sx, sy);

    if (state.activeTool === 'select') {
      // On a double-click the second pointerdown carries detail > 1. Skip the
      // drag setup so handleDoubleClick can start text editing without also
      // beginning a move drag that shifts the object and grabs a lock.
      if (e.detail > 1) {
        dispatch({ type: 'SELECT', payload: [] });
        return;
      }
      const sorted = [...state.objects].sort((a, b) => b.zIndex - a.zIndex);

      for (const obj of sorted) {
        if (lockedObjectIds.current.has(obj.id)) continue;
        const handle = hitTestHandle(pos, obj, state.zoom);
        if (handle) {
          dispatch({ type: 'SNAPSHOT' });
          dispatch({ type: 'SELECT', payload: [obj.id] });
          dragMode.current = 'resize';
          resizeHandle.current = handle;
          resizeIdRef.current = obj.id;
          originRef.current = pos;
          preDragObjectsRef.current = [obj];
          activeResizeResultRef.current = null;
          requestLock(obj.id);
          return;
        }
      }

      for (const obj of sorted) {
        if (lockedObjectIds.current.has(obj.id)) continue;
        if (hitTest(pos, obj, state.zoom)) {
          const ids = state.selectedIds.includes(obj.id) ? state.selectedIds : [obj.id];
          dispatch({ type: 'SNAPSHOT' });
          if (!state.selectedIds.includes(obj.id)) {
            dispatch({ type: 'SELECT', payload: ids });
          }
          dragMode.current = 'move';
          moveStartRef.current = pos;
          moveIdsRef.current = ids;
          const movingObjs = state.objects.filter(o => ids.includes(o.id));
          preDragObjectsRef.current = movingObjs;
          activeMoveUpdatesRef.current = null;
          selectedSnapshot.current = new Map(
            movingObjs.map(o => [o.id, { x: o.x, y: o.y }]),
          );
          for (const id of ids) requestLock(id);
          return;
        }
      }

      dispatch({ type: 'CLEAR_SELECTION' });
      return;
    }

    if (state.activeTool === 'eraser') {
      dispatch({ type: 'CLEAR_SELECTION' });
      dispatch({ type: 'SNAPSHOT' });
      eraserRef.current = new Set();
      dragMode.current = 'eraser';
      const sorted = [...state.objects].sort((a, b) => b.zIndex - a.zIndex);
      for (const obj of sorted) {
        if (lockedObjectIds.current.has(obj.id)) continue;
        if (hitTest(pos, obj, state.zoom)) {
          eraserRef.current.add(obj.id);
          dispatch({ type: 'DELETE_OBJECTS', payload: [obj.id], batch: true });
          void persistDelete([obj.id]);
          break;
        }
      }
      return;
    }

    if (state.activeTool === 'table') {
      updateTableInsert({ x: pos.x, y: pos.y, rows: 3, cols: 3 });
      return;
    }

    const id = crypto.randomUUID();
    dispatch({ type: 'SNAPSHOT' });
    if (state.activeTool === 'path') {
      const startPoints = [{ x: pos.x, y: pos.y }];
      const newPath: CanvasObject = {
        id,
        type: 'path',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        rotation: 0,
        fill: state.fillColor,
        stroke: state.strokeColor,
        strokeWidth: state.strokeWidth,
        opacity: state.opacity / 100,
        points: startPoints,
        zIndex: state.objects.length,
      };
      dispatch({ type: 'ADD_OBJECT', payload: newPath, batch: true });
      drawingRef.current = id;
      originRef.current = pos;
      activeDrawObjRef.current = newPath;
      activeDrawEndRef.current = pos;
      activePathPointsRef.current = [...startPoints];
      strokeBufferRef.current = [];
      dragMode.current = 'draw';
      liveDrawRef.current = { id, type: 'path', from: pos, to: pos };
      startLivePaint();
      return;
    }
    const isContainer = state.activeTool === 'codeSnippet';
    const containerW = 260;
    const containerH = 120;
    const newObj: CanvasObject = {
      id,
      type: state.activeTool as CanvasObject['type'],
      x: pos.x,
      y: pos.y,
      // Containers get their size baked in at creation so pointer-up and
      // rendering always see the real dimensions (a separate dispatch raced
      // React's async state and left the table at 0x0).
      width: isContainer ? containerW : 0,
      height: isContainer ? containerH : 0,
      rotation: 0,
      fill: state.fillColor,
      stroke: state.strokeColor,
      strokeWidth: state.strokeWidth,
      opacity: state.opacity / 100,
      zIndex: state.objects.length,
      ...(state.activeTool === 'codeSnippet' ? { text: '' } : {}),
    };
    dispatch({ type: 'ADD_OBJECT', payload: newObj, batch: true });
    drawingRef.current = id;
    originRef.current = pos;
    activeDrawObjRef.current = newObj;
    activeDrawEndRef.current = pos;
    dragMode.current = 'draw';
    if (
      state.activeTool === 'rectangle' ||
      state.activeTool === 'ellipse' ||
      state.activeTool === 'line' ||
      state.activeTool === 'arrow' ||
      state.activeTool === 'connector' ||
      state.activeTool === 'star' ||
      state.activeTool === 'triangle' ||
      state.activeTool === 'diamond' ||
      state.activeTool === 'pentagon' ||
      state.activeTool === 'hexagon'
    ) {
      liveDrawRef.current = { id, type: state.activeTool, from: pos, to: pos };
      startLivePaint();
    }
  }

  function flushDragNow() {
    if (dragFlushRef.current !== null) {
      cancelAnimationFrame(dragFlushRef.current);
      dragFlushRef.current = null;
    }
    const work = dragWorkRef.current;
    dragWorkRef.current = null;
    work?.();
  }

  function drawLiveStroke(ctx: CanvasRenderingContext2D) {
    const st = stateRef.current;
    const ld = liveDrawRef.current;
    if (!ld) return;
    ctx.save();
    ctx.translate(st.pan.x, st.pan.y);
    ctx.scale(st.zoom, st.zoom);
    try {
      const obj = st.objects.find(o => o.id === ld.id);
      if (ld.type === 'path') {
        const pts = activePathPointsRef.current.length > 0 ? activePathPointsRef.current : (obj?.points ?? []);
        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(pts[0]!.x, pts[0]!.y, Math.max((obj?.strokeWidth ?? st.strokeWidth) / 2, 1), 0, Math.PI * 2);
          ctx.fillStyle = obj?.stroke ?? st.strokeColor;
          ctx.fill();
        } else if (pts.length >= 2) {
          ctx.strokeStyle = obj?.stroke ?? st.strokeColor;
          ctx.lineWidth = obj?.strokeWidth ?? st.strokeWidth;
          ctx.globalAlpha = obj?.opacity ?? 1;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(pts[0]!.x, pts[0]!.y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
          ctx.stroke();
        }
      } else if (obj) {
        const end = activeDrawEndRef.current;
        const ox = originRef.current?.x ?? obj.x;
        const oy = originRef.current?.y ?? obj.y;
        const liveObj =
          end && obj.type !== 'codeSnippet'
            ? { ...obj, width: end.x - ox, height: end.y - oy }
            : obj;
        ctx.save();
        ctx.translate(liveObj.x, liveObj.y);
        ctx.rotate((liveObj.rotation * Math.PI) / 180);
        ctx.globalAlpha = liveObj.opacity;
        renderObject(ctx, { ...liveObj, x: 0, y: 0 });
        ctx.restore();
      }
    } finally {
      ctx.restore();
    }
  }

  function paintOnce() {
    const cvs = canvasRef.current;
    const container = containerRef.current;
    if (!cvs || !container) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w !== cvs.width || h !== cvs.height) {
      cvs.width = w;
      cvs.height = h;
    }
    renderFrame(ctx, stateRef.current);
    drawLiveStroke(ctx);
  }

  function startLivePaint() {
    if (livePaintRef.current !== null) return;
    const tick = () => {
      if (livePaintRef.current === null) return;
      paintOnce();
      livePaintRef.current = requestAnimationFrame(tick);
    };
    livePaintRef.current = requestAnimationFrame(tick);
  }

  function stopLivePaint() {
    if (livePaintRef.current !== null) {
      cancelAnimationFrame(livePaintRef.current);
      livePaintRef.current = null;
    }
    paintOnce();
    liveDrawRef.current = null;
  }

  function scheduleDragFlush(work: () => void) {
    dragWorkRef.current = work;
    if (dragFlushRef.current !== null) return;
    dragFlushRef.current = requestAnimationFrame(() => {
      dragFlushRef.current = null;
      const pending = dragWorkRef.current;
      dragWorkRef.current = null;
      if (pending) {
        dragStatsRef.current.frames++;
        pending();
      }
    });
  }

  function handlePointerMove(e: React.PointerEvent) {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (panningRef.current) {
      dispatch({ type: 'SET_PAN', payload: { x: sx - panOriginRef.current.x, y: sy - panOriginRef.current.y } });
      return;
    }

    const pos = screenToCanvas(sx, sy);
    emitCursor(pos.x, pos.y);
    dragStatsRef.current.events++;

    if (dragMode.current === 'move' && moveStartRef.current) {
      const dx = pos.x - moveStartRef.current.x;
      const dy = pos.y - moveStartRef.current.y;
      const updates = moveIdsRef.current.map(id => ({
        id,
        x: (selectedSnapshot.current.get(id)?.x || 0) + dx,
        y: (selectedSnapshot.current.get(id)?.y || 0) + dy,
      }));
      activeMoveUpdatesRef.current = updates;
      scheduleDragFlush(() => {
        dispatch({ type: 'UPDATE_OBJECTS', payload: updates, batch: true });
        // Real-time: broadcast the moved objects so collaborators see the
        // drag live, not just on pointer-up.
        for (const u of updates) {
          const o = preDragObjectsRef.current.find(x => x.id === u.id) ?? stateRef.current.objects.find(x => x.id === u.id);
          if (o) broadcastObjectUpdate({ ...o, x: u.x, y: u.y });
        }
      });
      return;
    }

    if (dragMode.current === 'resize' && originRef.current) {
      const baseObj = preDragObjectsRef.current[0] ?? stateRef.current.objects.find(o => o.id === resizeIdRef.current);
      if (baseObj && resizeHandle.current) {
        const result = handleResize(baseObj, resizeHandle.current, originRef.current, pos);
        activeResizeResultRef.current = result;
        scheduleDragFlush(() => {
          dispatch({
            type: 'RESIZE_OBJECT',
            payload: { id: baseObj.id, ...result },
            batch: true,
          });
          // Real-time: broadcast the resized object mid-drag.
          broadcastObjectUpdate({ ...baseObj, ...result });
        });
      }
      return;
    }

    if (dragMode.current === 'eraser') {
      const sorted = [...stateRef.current.objects].sort((a, b) => b.zIndex - a.zIndex);
      for (const obj of sorted) {
        if (eraserRef.current.has(obj.id)) continue;
        if (lockedObjectIds.current.has(obj.id)) continue;
        if (hitTest(pos, obj, state.zoom)) {
          eraserRef.current.add(obj.id);
          dispatch({ type: 'DELETE_OBJECTS', payload: [obj.id], batch: true });
          void persistDelete([obj.id]);
        }
      }
      return;
    }

    if (dragMode.current !== 'draw' || !drawingRef.current || !originRef.current) return;
    const drawing = activeDrawObjRef.current ?? stateRef.current.objects.find(o => o.id === drawingRef.current);
    if (drawing?.type === 'path') {
      const ptsList = activePathPointsRef.current;
      const last = ptsList[ptsList.length - 1];
      if (last && (Math.abs(pos.x - last.x) >= 2 / state.zoom || Math.abs(pos.y - last.y) >= 2 / state.zoom)) {
        ptsList.push({ x: pos.x, y: pos.y });
        if (liveDrawRef.current) liveDrawRef.current.to = pos;
        const snapshotPts = [...ptsList];
        scheduleDragFlush(() => {
          const d = activeDrawObjRef.current ?? stateRef.current.objects.find(o => o.id === drawingRef.current);
          if (!d) return;
          const updated = { ...d, points: snapshotPts };
          dispatch({
            type: 'UPDATE_OBJECT',
            payload: { id: d.id, points: snapshotPts },
            batch: true,
          });
          // Live-broadcast the growing stroke so collaborators see the
          // pencil line in real time, not just on pointer-up.
          broadcastObjectUpdate(updated);
        });
      }
      return;
    }
    const drawId = drawingRef.current;
    const ox = originRef.current.x;
    const oy = originRef.current.y;
    activeDrawEndRef.current = pos;
    if (liveDrawRef.current) liveDrawRef.current.to = pos;
    scheduleDragFlush(() => {
      const width = pos.x - ox;
      const height = pos.y - oy;
      dispatch({
        type: 'UPDATE_OBJECT',
        payload: { id: drawId, width, height },
        batch: true,
      });
      // Real-time: broadcast the growing shape (rectangle/ellipse/line/
      // arrow) so collaborators see it draw live.
      const d = activeDrawObjRef.current ?? stateRef.current.objects.find(o => o.id === drawId);
      if (d) broadcastObjectUpdate({ ...d, width, height });
    });
  }

  function handlePointerUp(e: React.PointerEvent) {
    flushDragNow();
    const stats = dragStatsRef.current;
    dragStatsRef.current = { events: 0, frames: 0 };
    if (stats.events > 30) {
      console.debug(`[canvas] drag: ${stats.events} events -> ${stats.frames} frames`);
    }
    const current = stateRef.current;
    if (dragMode.current === 'draw' && drawingRef.current && originRef.current) {
      stopLivePaint();
      const obj = activeDrawObjRef.current ?? current.objects.find(o => o.id === drawingRef.current);
      if (obj) {
        if (obj.type === 'path') {
          const pts = activePathPointsRef.current.length > 0 ? activePathPointsRef.current : (obj.points ?? []);
          const box = normalizePathPoints(pts);
          if (!box) {
            dispatch({ type: 'REVERT_LAST_SNAPSHOT' });
          } else {
            const normalized: CanvasObject = {
              ...obj,
              ...box,
            };
            dispatch({ type: 'UPDATE_OBJECT', payload: normalized, batch: true });
            void persistCreate(normalized, { batch: true });
          }
        } else {
          const end = activeDrawEndRef.current ?? originRef.current;
          const rawWidth = end.x - originRef.current.x;
          const rawHeight = end.y - originRef.current.y;
          const tiny = Math.abs(rawWidth) < 3 && Math.abs(rawHeight) < 3;
          const isNote = obj.type === 'text' || obj.type === 'stickyNote' || obj.type === 'table' || obj.type === 'codeSnippet';
          if (tiny && !isNote) {
            dispatch({ type: 'REVERT_LAST_SNAPSHOT' });
          } else {
            const bounds = tiny
              ? {
                  x: obj.x,
                  y: obj.y,
                  width: obj.type === 'stickyNote' ? 160 : obj.type === 'table' ? 240 : obj.type === 'codeSnippet' ? 260 : 20,
                  height: obj.type === 'stickyNote' ? 100 : obj.type === 'table' ? 140 : obj.type === 'codeSnippet' ? 120 : 20,
                }
              : normalizeDragBounds(obj.type, obj.x, obj.y, rawWidth, rawHeight);
            const normalized: CanvasObject = {
              ...obj,
              ...bounds,
            };
            dispatch({
              type: 'UPDATE_OBJECT',
              payload: normalized,
              batch: true,
            });
            void persistCreate(normalized, { batch: true });
            if (obj.type === 'text' || obj.type === 'stickyNote') startTextEdit(normalized.id, normalized);
            else if (obj.type === 'codeSnippet') startCodeEdit(normalized.id, normalized);
          }
        }
      }
    } else if (dragMode.current === 'move' && moveIdsRef.current.length > 0) {
      const updates = activeMoveUpdatesRef.current;
      if (updates && updates.length > 0) {
        const updateMap = new Map(updates.map(u => [u.id, u]));
        const moved = moveIdsRef.current
          .map(id => {
            const base = preDragObjectsRef.current.find(o => o.id === id) ?? current.objects.find(o => o.id === id);
            const u = updateMap.get(id);
            return base && u ? { ...base, x: u.x, y: u.y } : null;
          })
          .filter((o): o is CanvasObject => Boolean(o));
        if (moved.length > 0) {
          dispatch({ type: 'UPDATE_OBJECTS', payload: updates, batch: true });
          void persistUpdateMany(moved);
        }
      } else {
        dispatch({ type: 'REVERT_LAST_SNAPSHOT' });
      }
    } else if (dragMode.current === 'resize' && resizeIdRef.current) {
      const result = activeResizeResultRef.current;
      const base = preDragObjectsRef.current[0] ?? current.objects.find(o => o.id === resizeIdRef.current);
      if (result && base) {
        const updated = { ...base, ...result };
        dispatch({
          type: 'RESIZE_OBJECT',
          payload: { id: updated.id, x: updated.x, y: updated.y, width: updated.width, height: updated.height },
          batch: true,
        });
        void persistUpdate(updated);
      } else {
        dispatch({ type: 'REVERT_LAST_SNAPSHOT' });
      }
    }
    for (const id of [...moveIdsRef.current, resizeIdRef.current].filter(Boolean)) {
      releaseLock(id as string);
    }
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch { /* ignore */ }
    resetPointerInteractionRefs();
  }

  function resetPointerInteractionRefs() {
    if (dragFlushRef.current !== null) {
      cancelAnimationFrame(dragFlushRef.current);
      dragFlushRef.current = null;
    }
    dragWorkRef.current = null;
    if (livePaintRef.current !== null) {
      cancelAnimationFrame(livePaintRef.current);
      livePaintRef.current = null;
    }
    liveDrawRef.current = null;
    strokeBufferRef.current = [];
    activeDrawObjRef.current = null;
    activeDrawEndRef.current = null;
    activePathPointsRef.current = [];
    activeMoveUpdatesRef.current = null;
    activeResizeResultRef.current = null;
    preDragObjectsRef.current = [];
    dragStatsRef.current = { events: 0, frames: 0 };
    drawingRef.current = null;
    originRef.current = null;
    panningRef.current = false;
    containerRef.current?.classList.remove('cursor-grabbing');
    dragMode.current = 'none';
    eraserRef.current = new Set();
    resizeHandle.current = null;
    resizeIdRef.current = null;
    moveIdsRef.current = [];
    moveStartRef.current = null;
  }

  const endSpacePan = useCallback(() => {
    const { nextState, restoredTool } = stopTemporarySpacePan(spacePanRef.current);
    spacePanRef.current = nextState;
    spaceRef.current = false;
    setSpacePanning(false);
    panningRef.current = false;
    containerRef.current?.classList.remove('cursor-grab');
    containerRef.current?.classList.remove('cursor-grabbing');
    if (restoredTool) {
      dispatch({ type: 'SET_ACTIVE_TOOL', payload: restoredTool });
    }
  }, [dispatch]);

  const cancelPointerInteraction = useCallback(() => {
    const mode = dragMode.current;
    if (mode === 'draw' || mode === 'move' || mode === 'resize') {
      dispatch({ type: 'REVERT_LAST_SNAPSHOT' });
      if (mode === 'move' || mode === 'resize') {
        for (const obj of preDragObjectsRef.current) {
          broadcastObjectUpdate(obj);
        }
      }
    }
    for (const id of [...moveIdsRef.current, resizeIdRef.current].filter(Boolean)) {
      releaseLock(id as string);
    }
    resetPointerInteractionRefs();
  }, [broadcastObjectUpdate, dispatch, releaseLock]);

  function handlePointerCancel(e: React.PointerEvent) {
    cancelPointerInteraction();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch { /* ignore */ }
  }

  const cancelCurrentInteractionAndSelect = useCallback(() => {
    cancelPointerInteraction();
    if (editingTextRef.current) handleTextEditCancel();
    if (editingPadRef.current) handlePadCancel();
    if (tableInsertRef.current) {
      updateTableInsert(null);
    }
    setContextMenu(null);
    spacePanRef.current = { active: false, previousTool: null };
    spaceRef.current = false;
    setSpacePanning(false);
    containerRef.current?.classList.remove('cursor-grab');
    containerRef.current?.classList.remove('cursor-grabbing');
    dispatch({ type: 'CLEAR_SELECTION' });
    dispatch({ type: 'SET_ACTIVE_TOOL', payload: 'select' });
  }, [cancelPointerInteraction, dispatch, handlePadCancel, handleTextEditCancel, updateTableInsert]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelCurrentInteractionAndSelect();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (editingTextRef.current || editingPadRef.current || tableInsertRef.current) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) {
          spacePanRef.current = startTemporarySpacePan(
            spacePanRef.current,
            stateRef.current.activeTool,
          );
          spaceRef.current = true;
          setSpacePanning(true);
          containerRef.current?.classList.add('cursor-grab');
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedIds.length > 0 && !state.selectedIds.some(id => lockedObjectIds.current.has(id))) {
          dispatch({ type: 'DELETE_OBJECTS', payload: state.selectedIds });
          void persistDelete(state.selectedIds);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        const st = stateRef.current;
        if (e.shiftKey) {
          const targetSnap = st.history.future[0];
          if (!targetSnap) return;
          dispatch({ type: 'REDO' });
          void syncSnapshot(st.objects, targetSnap);
        } else {
          const targetSnap = st.history.past[st.history.past.length - 1];
          if (!targetSnap) return;
          dispatch({ type: 'UNDO' });
          void syncSnapshot(st.objects, targetSnap);
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const tool: Record<string, ToolType> = {
          v: 'select', r: 'rectangle', o: 'ellipse', l: 'line',
          a: 'arrow', p: 'path', t: 'text', n: 'stickyNote', c: 'connector', e: 'eraser',
        };
        const next = tool[e.key.toLowerCase()];
        if (next) dispatch({ type: 'SET_ACTIVE_TOOL', payload: next });
      }
    }
    function handleKeyUp(e: KeyboardEvent) {
      if (e.code === 'Space') {
        endSpacePan();
      }
    }
    function handleWindowBlur() {
      endSpacePan();
      cancelPointerInteraction();
    }
    function handleVisibilityChange() {
      if (document.hidden) {
        endSpacePan();
        cancelPointerInteraction();
      }
    }
    window.addEventListener('keydown', handleKey);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [state.selectedIds, dispatch, persistDelete, syncSnapshot, endSpacePan, cancelPointerInteraction, cancelCurrentInteractionAndSelect]);

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const el = cvs;
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const scale = +(state.zoom * (e.deltaY > 0 ? 0.9 : 1.1)).toFixed(2);
        dispatch({
          type: 'ZOOM_AT',
          payload: { scale, cx: e.clientX - rect.left, cy: e.clientY - rect.top },
        });
      }
    }
    cvs.addEventListener('wheel', onWheel, { passive: false });
    return () => cvs.removeEventListener('wheel', onWheel);
  }, [state.zoom, dispatch]);

  return (
    <div className="relative flex flex-1 overflow-hidden">
      <div ref={containerRef} className="relative flex-1 overflow-hidden bg-surface-950">
        <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
        <canvas
          ref={canvasRef}
          data-canvas="surface"
          className={`h-full w-full touch-none ${
            spacePanning
              ? 'cursor-grab'
              : state.activeTool === 'select'
                ? 'cursor-default'
                : state.activeTool === 'text'
                  ? 'cursor-text'
                  : 'cursor-crosshair'
          }`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onContextMenu={handleContextMenu}
          onDoubleClick={handleDoubleClick}
        />
        {state.objects.length === 0 && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2">
            <p className="text-xs text-surface-500">Pick a tool and draw on the canvas</p>
            <p className="text-[10px] tracking-wide text-surface-600">
              V select · R rect · O ellipse · L line · A arrow · P pencil · T text · N note · C connector · E eraser — Ctrl+scroll to zoom, Space to pan
            </p>
          </div>
        )}
        {remoteCursors.map((c) => {
          const color = cursorColor(c.userId);
          return (
            <div
              key={c.userId}
              className="pointer-events-none absolute z-40"
              style={{
                left: c.x * state.zoom + state.pan.x,
                top: c.y * state.zoom + state.pan.y,
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" className="drop-shadow">
                <path d="M4 2 L20 11 L11.5 12.5 L8.5 20 Z" fill={color} stroke="rgba(2,6,23,0.9)" strokeWidth="1.5" />
              </svg>
              <span
                className="absolute left-3 top-2 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium text-white shadow"
                style={{ backgroundColor: color }}
              >
                {c.displayName}
              </span>
            </div>
          );
        })}
        {[...objectLocks.entries()].map(([objectId, lock]) => {
          const obj = state.objects.find(o => o.id === objectId);
          if (!obj) return null;
          const color = cursorColor(lock.userId);
          return (
            <div
              key={`lock-${objectId}`}
              className="pointer-events-none absolute z-30 flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium text-white shadow"
              style={{
                left: obj.x * state.zoom + state.pan.x,
                top: obj.y * state.zoom + state.pan.y - 22,
                borderColor: `${color}66`,
                backgroundColor: 'rgba(2,6,23,0.85)',
              }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              {lock.displayName}
            </div>
          );
        })}
        {editingText && (() => {
          const obj = state.objects.find(o => o.id === editingText.id);
          if (!obj) return null;
          const left = obj.x * state.zoom + state.pan.x;
          const top = obj.y * state.zoom + state.pan.y;
          const width = Math.max(obj.width * state.zoom, 220);
          return (
            <>
              <div
                className="absolute inset-0 z-50"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  handleTextEditCommit();
                }}
              />
              <div
                className="absolute z-50 rounded-lg border border-primary-500/60 bg-surface-800/95 p-1 shadow-xl backdrop-blur-sm"
                style={{ left, top, width, minHeight: 44 }}
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault();
                }}
                onPointerDown={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
                onDoubleClick={e => e.stopPropagation()}
              >
                <textarea
                  autoFocus
                  value={editingText.text}
                  onChange={e => updateEditingText({ ...editingText, text: e.target.value })}
                  onBlur={handleTextEditCommit}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelCurrentInteractionAndSelect();
                    }
                  }}
                  className="h-full min-h-[36px] w-full resize-none bg-transparent p-1 text-sm text-surface-100 outline-none"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => e.stopPropagation()}
                />
              </div>
            </>
          );
        })()}
        {editingPad && (() => {
          const obj = state.objects.find(o => o.id === editingPad.id);
          if (!obj) return null;
          const isCode = obj.type === 'codeSnippet';
          const left = obj.x * state.zoom + state.pan.x;
          const top = obj.y * state.zoom + state.pan.y;
          const width = Math.max(obj.width * state.zoom, 260);
          const height = Math.max(obj.height * state.zoom, 140);
          return (
            <>
              <div
                className="absolute inset-0 z-50"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  handlePadCommit();
                }}
              />
              <div
                tabIndex={-1}
                className="absolute z-50 rounded-lg border border-primary-500/60 bg-surface-800/95 p-1 shadow-xl backdrop-blur-sm outline-none"
                style={{ left, top, width, height }}
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault();
                }}
                onPointerDown={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
                onDoubleClick={e => e.stopPropagation()}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    handlePadCommit();
                  }
                }}
              >
                <div className="mb-1 flex items-center justify-between px-1">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-surface-500">
                    {isCode ? 'Code snippet' : 'Table'}
                  </span>
                  {!isCode && (
                    <div className="flex items-center gap-1.5 text-[10px] text-surface-400">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => { e.stopPropagation(); updateEditingPad(p => p ? { ...p, rows: Math.max(1, p.rows - 1) } : p); }}
                        className="flex h-4 w-4 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Remove row"
                        aria-label="Remove row"
                      >−</button>
                      <span>{editingPad.rows} × {editingPad.cols}</span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => { e.stopPropagation(); updateEditingPad(p => p ? { ...p, rows: Math.min(20, p.rows + 1) } : p); }}
                        className="flex h-4 w-4 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Add row"
                        aria-label="Add row"
                      >+</button>
                      <span className="mx-0.5 text-surface-600">/</span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => { e.stopPropagation(); updateEditingPad(p => p ? { ...p, cols: Math.max(1, p.cols - 1) } : p); }}
                        className="flex h-4 w-4 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Remove column"
                        aria-label="Remove column"
                      >−</button>
                      <span>{editingPad.cols}</span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => { e.stopPropagation(); updateEditingPad(p => p ? { ...p, cols: Math.min(12, p.cols + 1) } : p); }}
                        className="flex h-4 w-4 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Add column"
                        aria-label="Add column"
                      >+</button>
                    </div>
                  )}
                </div>
                <textarea
                  autoFocus
                  value={editingPad.value}
                  onChange={e => updateEditingPad({ ...editingPad, value: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelCurrentInteractionAndSelect();
                    }
                  }}
                  spellCheck={false}
                  className={`h-[calc(100%-22px)] w-full resize-none bg-surface-950 p-2 text-xs text-surface-100 outline-none ${
                    isCode ? 'font-mono' : ''
                  }`}
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => e.stopPropagation()}
                />
              </div>
            </>
          );
        })()}
        {tableInsert && (() => {
          const left = tableInsert.x * state.zoom + state.pan.x;
          const top = tableInsert.y * state.zoom + state.pan.y;
          return (
            <>
              <div
                className="absolute inset-0 z-50"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  updateTableInsert(null);
                }}
              />
              <div
                className="absolute z-50 w-56 rounded-lg border border-primary-500/60 bg-surface-800/95 p-3 shadow-xl backdrop-blur-sm"
                style={{ left, top }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-surface-500">
                  Insert table
                </p>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-400">Rows</span>
                    <div className="flex items-center gap-1.5 text-xs text-surface-200">
                      <button
                        type="button"
                        onClick={() => updateTableInsert((t) => t ? { ...t, rows: Math.max(1, t.rows - 1) } : t)}
                        className="flex h-5 w-5 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Remove row"
                        aria-label="Remove row"
                      >−</button>
                      <span className="w-6 text-center tabular-nums">{tableInsert.rows}</span>
                      <button
                        type="button"
                        onClick={() => updateTableInsert((t) => t ? { ...t, rows: Math.min(20, t.rows + 1) } : t)}
                        className="flex h-5 w-5 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Add row"
                        aria-label="Add row"
                      >+</button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-surface-400">Columns</span>
                    <div className="flex items-center gap-1.5 text-xs text-surface-200">
                      <button
                        type="button"
                        onClick={() => updateTableInsert((t) => t ? { ...t, cols: Math.max(1, t.cols - 1) } : t)}
                        className="flex h-5 w-5 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Remove column"
                        aria-label="Remove column"
                      >−</button>
                      <span className="w-6 text-center tabular-nums">{tableInsert.cols}</span>
                      <button
                        type="button"
                        onClick={() => updateTableInsert((t) => t ? { ...t, cols: Math.min(12, t.cols + 1) } : t)}
                        className="flex h-5 w-5 items-center justify-center rounded bg-surface-700 hover:bg-surface-600"
                        title="Add column"
                        aria-label="Add column"
                      >+</button>
                    </div>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={handleTableInsert}
                    className="flex-1 rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-500"
                  >
                    Insert
                  </button>
                  <button
                    type="button"
                    onClick={() => updateTableInsert(null)}
                    className="rounded-lg border border-surface-700 px-3 py-1.5 text-xs text-surface-400 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </>
          );
        })()}
        {contextMenu && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={() => setContextMenu(null)}
            onEditText={(() => {
              if (state.selectedIds.length !== 1) return undefined;
              const sel = state.objects.find(o => o.id === state.selectedIds[0]);
              if (!sel || (sel.type !== 'text' && sel.type !== 'stickyNote')) return undefined;
              return () => startTextEdit(sel.id);
            })()}
          />
        )}
      </div>
      {state.layersOpen && <LayerPanel />}
    </div>
  );
}

function cursorColor(userId: string): string {
  const palette = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316'] as const;
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length]!;
}
