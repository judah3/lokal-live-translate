import { useEffect, useMemo, useRef, useState } from "react";
import type { AppSettings, CaptureState, EngineEvent } from "../types/contracts";

const STREAM_FLUSH_MS = 200;
const URGENT_EVENTS = new Set<EngineEvent["type"]>([
  "status",
  "model_status",
  "transcription_final",
  "translation_final",
  "error"
]);

const initialState: CaptureState = {
  listening: false,
  activeAudio: false,
  rms: 0,
  latencyMs: 0,
  partialText: "",
  partialTranslationText: "",
  rawTranscriptLines: [],
  transcriptLines: [],
  translationLines: [],
  sentenceRowMap: {}
};

export function useEngineSocket(settings: AppSettings) {
  const [state, setState] = useState<CaptureState>(initialState);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushDueAtRef = useRef<number>(0);
  const pendingEventsRef = useRef<EngineEvent[]>([]);
  const closedRef = useRef(false);

  useEffect(() => {
    closedRef.current = false;

    const flushBufferedEvents = () => {
      if (pendingEventsRef.current.length === 0) {
        return;
      }
      const events = pendingEventsRef.current;
      pendingEventsRef.current = [];
      setState((prev) => events.reduce(reduceState, prev));
    };

    const scheduleFlush = (delayMs: number) => {
      if (closedRef.current) {
        return;
      }
      const dueAt = Date.now() + delayMs;
      if (flushTimerRef.current && flushDueAtRef.current <= dueAt) {
        return;
      }
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
      }
      flushDueAtRef.current = dueAt;
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null;
        flushDueAtRef.current = 0;
        flushBufferedEvents();
      }, delayMs);
    };

    const enqueueEvent = (msg: EngineEvent) => {
      pendingEventsRef.current.push(msg);
      scheduleFlush(URGENT_EVENTS.has(msg.type) ? 0 : STREAM_FLUSH_MS);
    };

    const connect = () => {
      if (closedRef.current) {
        return;
      }
      const ws = new WebSocket("ws://127.0.0.1:8765/ws");
      wsRef.current = ws;

      ws.onopen = () => {
        setState((prev) => ({ ...prev, lastError: undefined }));
        ws.send(JSON.stringify({ type: "update_config", payload: settings }));
      };

      ws.onmessage = (event) => {
        try {
          const msg: EngineEvent = JSON.parse(String(event.data));
          enqueueEvent(msg);
        } catch {
          setState((prev) => ({ ...prev, lastError: "Invalid engine payload" }));
        }
      };

      ws.onerror = () => {
        setState((prev) => ({ ...prev, lastError: "Engine websocket error" }));
      };

      ws.onclose = () => {
        if (closedRef.current) {
          return;
        }
        reconnectTimer.current = setTimeout(connect, 1200);
      };
    };

    connect();
    return () => {
      closedRef.current = true;
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
      }
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
      }
      pendingEventsRef.current = [];
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "update_config", payload: settings }));
    }
  }, [settings]);

  const api = useMemo(
    () => ({
      clear: () => {
        if (flushTimerRef.current) {
          clearTimeout(flushTimerRef.current);
          flushTimerRef.current = null;
          flushDueAtRef.current = 0;
        }
        pendingEventsRef.current = [];
        setState(initialState);
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "clear" }));
        }
      }
    }),
    []
  );

  return { state, ...api };
}

function reduceState(prev: CaptureState, msg: EngineEvent): CaptureState {
  switch (msg.type) {
    case "status":
      {
      const nextListening = Boolean(msg.payload.listening);
      const nextActiveAudio = Boolean(msg.payload.activeAudio ?? prev.activeAudio);
      const transitionedToIdle = prev.activeAudio === true && nextActiveAudio === false;
      const shouldInsertPauseGap =
        nextListening &&
        transitionedToIdle &&
        (prev.transcriptLines.length > 0 || prev.translationLines.length > 0);

      const transcriptLines = shouldInsertPauseGap
        ? [...prev.transcriptLines, ""]
        : prev.transcriptLines;
      const translationLines = shouldInsertPauseGap
        ? [...prev.translationLines, ""]
        : prev.translationLines;

      return {
        ...prev,
        listening: nextListening,
        activeAudio: nextActiveAudio,
        rms: Number(msg.payload.rms ?? prev.rms ?? 0),
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs),
        transcriptLines,
        translationLines,
        partialText: transitionedToIdle ? "" : prev.partialText,
        partialTranslationText: transitionedToIdle ? "" : prev.partialTranslationText,
        runtimeDevice: String(msg.payload.device ?? prev.runtimeDevice ?? ""),
        runtimeComputeType: String(msg.payload.computeType ?? prev.runtimeComputeType ?? "")
      };
      }
    case "transcription_partial":
      return {
        ...prev,
        partialText: String(msg.payload.text ?? ""),
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
    case "transcription_raw":
      {
      const text = String(msg.payload.text ?? "").trim();
      if (!text) {
        return prev;
      }
      const nextLines = mergeRawLines(prev.rawTranscriptLines, text);
      const clipped = nextLines.length > 500 ? nextLines.slice(nextLines.length - 500) : nextLines;
      return {
        ...prev,
        rawTranscriptLines: clipped,
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
      }
    case "model_status":
      if (String(msg.payload.component) === "transcription") {
        return {
          ...prev,
          transcriptionModelStatus: toModelStatus(msg.payload.status, prev.transcriptionModelStatus)
        };
      }
      if (String(msg.payload.component) === "translation") {
        return {
          ...prev,
          translationModelStatus: toModelStatus(msg.payload.status, prev.translationModelStatus)
        };
      }
      return prev;
    case "translation_partial":
      return {
        ...prev,
        partialTranslationText: String(msg.payload.text ?? ""),
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
    case "transcription_final":
      {
      const sentenceId = String(msg.payload.sentenceId ?? "");
      const rowIndex = resolveRowIndex(prev, sentenceId);
      const text = String(msg.payload.text ?? "");
      const transcriptLines = upsertLine(prev.transcriptLines, rowIndex, text);
      const translationLines = ensureLineLength(prev.translationLines, transcriptLines.length);
      const sentenceRowMap = sentenceId
        ? { ...prev.sentenceRowMap, [sentenceId]: rowIndex }
        : prev.sentenceRowMap;
      return {
        ...prev,
        transcriptLines,
        translationLines,
        sentenceRowMap,
        partialText: "",
        partialTranslationText: "",
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
      }
    case "translation_final":
      {
      const sentenceId = String(msg.payload.sentenceId ?? "");
      const rowIndex = resolveRowIndex(prev, sentenceId);
      const translationLines = upsertLine(prev.translationLines, rowIndex, String(msg.payload.text ?? ""));
      const transcriptLines = ensureLineLength(prev.transcriptLines, translationLines.length);
      const sentenceRowMap = sentenceId
        ? { ...prev.sentenceRowMap, [sentenceId]: rowIndex }
        : prev.sentenceRowMap;
      return {
        ...prev,
        transcriptLines,
        translationLines,
        sentenceRowMap,
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
      }
    case "error":
      return { ...prev, lastError: String(msg.payload.message ?? "Unknown error") };
    default:
      return prev;
  }
}

function ensureLineLength(lines: string[], targetLength: number): string[] {
  if (lines.length >= targetLength) {
    return lines;
  }
  const next = [...lines];
  while (next.length < targetLength) {
    next.push("");
  }
  return next;
}

function upsertLine(lines: string[], index: number, value: string): string[] {
  const next = ensureLineLength(lines, index + 1);
  next[index] = value;
  return next;
}

function resolveRowIndex(state: CaptureState, sentenceId: string): number {
  if (sentenceId && sentenceId in state.sentenceRowMap) {
    return state.sentenceRowMap[sentenceId];
  }
  return Math.max(state.transcriptLines.length, state.translationLines.length);
}

function mergeRawLines(lines: string[], value: string): string[] {
  if (lines.length === 0) {
    return [value];
  }

  const lastIndex = lines.length - 1;
  const previous = lines[lastIndex];
  if (previous === value) {
    return lines;
  }

  if (shouldReplaceRawLine(previous, value)) {
    const next = [...lines];
    next[lastIndex] = value;
    return next;
  }

  return [...lines, value];
}

function shouldReplaceRawLine(previous: string, next: string): boolean {
  if (next.startsWith(previous) || previous.startsWith(next)) {
    return true;
  }

  const previousWords = wordCount(previous);
  const nextWords = wordCount(next);
  if (previousWords <= 3 || nextWords <= 3) {
    return true;
  }

  const commonPrefixRatio = longestCommonPrefixLength(previous, next) / Math.max(1, Math.min(previous.length, next.length));
  return commonPrefixRatio >= 0.45;
}

function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function longestCommonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) {
    i += 1;
  }
  return i;
}

function toModelStatus(
  value: unknown,
  fallback?: "not_downloaded" | "downloading" | "ready"
): "not_downloaded" | "downloading" | "ready" | undefined {
  const v = String(value ?? "");
  if (v === "not_downloaded" || v === "downloading" || v === "ready") {
    return v;
  }
  return fallback;
}
