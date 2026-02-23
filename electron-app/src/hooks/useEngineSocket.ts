import { useEffect, useMemo, useRef, useState } from "react";
import type { AppSettings, CaptureState, EngineEvent } from "../types/contracts";

const STREAM_FLUSH_MS = 50;
const RECONNECT_BASE_MS = 900;
const RECONNECT_MAX_MS = 8000;
const MAX_CONVERSATION_LINES = 14;
const CAPTION_MODE_MAX_LINES = 1;
const URGENT_EVENTS = new Set<EngineEvent["type"]>([
  "status",
  "model_status",
  "transcription_partial",
  "translation_partial",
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
  partialPhase: undefined,
  partialConfidence: undefined,
  partialTranslationText: "",
  rawTranscriptLines: [],
  transcriptLines: [],
  translationLines: [],
  sentenceRowMap: {},
  pendingTranslationSentenceIds: {}
};

export function useEngineSocket(settings: AppSettings, options?: { liveCaptionMode?: boolean; translationOnlyMode?: boolean }) {
  const [state, setState] = useState<CaptureState>(initialState);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushDueAtRef = useRef<number>(0);
  const pendingEventsRef = useRef<EngineEvent[]>([]);
  const closedRef = useRef(false);
  const liveCaptionMode = Boolean(options?.liveCaptionMode);
  const translationOnlyMode = Boolean(options?.translationOnlyMode);
  const liveCaptionModeRef = useRef(liveCaptionMode);
  const translationOnlyModeRef = useRef(translationOnlyMode);

  useEffect(() => {
    liveCaptionModeRef.current = liveCaptionMode;
    translationOnlyModeRef.current = translationOnlyMode;
    setState((prev) => trimConversationLines(prev, liveCaptionMode ? CAPTION_MODE_MAX_LINES : MAX_CONVERSATION_LINES));
  }, [liveCaptionMode, translationOnlyMode]);

  useEffect(() => {
    closedRef.current = false;

    const flushBufferedEvents = () => {
      if (pendingEventsRef.current.length === 0) {
        return;
      }
      const events = pendingEventsRef.current;
      pendingEventsRef.current = [];
      setState((prev) =>
        events.reduce(
          (acc, msg) => reduceState(acc, msg, liveCaptionModeRef.current, translationOnlyModeRef.current),
          prev
        )
      );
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
        reconnectAttemptRef.current = 0;
        setState((prev) => ({ ...prev, lastError: undefined }));
        ws.send(
          JSON.stringify({
            type: "update_config",
            payload: { ...settings, translationOnlyMode: translationOnlyModeRef.current }
          })
        );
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
        wsRef.current = null;
        reconnectAttemptRef.current += 1;
        const delayMs = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * (2 ** (reconnectAttemptRef.current - 1)));
        setState((prev) => ({ ...prev, lastError: "Engine disconnected. Reconnecting..." }));
        reconnectTimer.current = setTimeout(connect, delayMs);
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
      wsRef.current.send(
        JSON.stringify({
          type: "update_config",
          payload: { ...settings, translationOnlyMode: translationOnlyModeRef.current }
        })
      );
    }
  }, [settings, translationOnlyMode]);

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

function reduceState(prev: CaptureState, msg: EngineEvent, liveCaptionMode: boolean, translationOnlyMode: boolean): CaptureState {
  const maxLines = liveCaptionMode ? CAPTION_MODE_MAX_LINES : MAX_CONVERSATION_LINES;
  switch (msg.type) {
    case "status":
      {
      const nextListening = Boolean(msg.payload.listening);
      const nextActiveAudio = Boolean(msg.payload.activeAudio ?? prev.activeAudio);
      const transitionedToIdle = prev.activeAudio === true && nextActiveAudio === false;
      const shouldInsertPauseGap =
        !liveCaptionMode &&
        nextListening &&
        transitionedToIdle &&
        (prev.transcriptLines.length > 0 || prev.translationLines.length > 0);

      const transcriptLines = shouldInsertPauseGap
        ? [...prev.transcriptLines, ""]
        : prev.transcriptLines;
      const translationLines = shouldInsertPauseGap
        ? [...prev.translationLines, ""]
        : prev.translationLines;
      const nextState = {
        ...prev,
        listening: nextListening,
        activeAudio: nextActiveAudio,
        rms: Number(msg.payload.rms ?? prev.rms ?? 0),
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs),
        transcriptLines,
        translationLines,
        partialText: transitionedToIdle ? "" : prev.partialText,
        partialPhase: transitionedToIdle ? undefined : prev.partialPhase,
        partialConfidence: transitionedToIdle ? undefined : prev.partialConfidence,
        partialTranslationText: transitionedToIdle ? "" : prev.partialTranslationText,
        runtimeDevice: String(msg.payload.device ?? prev.runtimeDevice ?? ""),
        runtimeComputeType: String(msg.payload.computeType ?? prev.runtimeComputeType ?? "")
      };
      return trimConversationLines(nextState, maxLines);
      }
    case "transcription_partial":
      if (translationOnlyMode) {
        return {
          ...prev,
          latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
        };
      }
      return {
        ...prev,
        partialText: String(msg.payload.text ?? ""),
        partialPhase: toPartialPhase(msg.payload.phase, prev.partialPhase),
        partialConfidence: toFiniteNumber(msg.payload.confidence, prev.partialConfidence),
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      };
    case "transcription_raw":
      if (translationOnlyMode) {
        return {
          ...prev,
          latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
        };
      }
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
      if (translationOnlyMode) {
        return {
          ...prev,
          partialText: "",
          partialPhase: undefined,
          partialConfidence: undefined,
          latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
        };
      }
      {
      const sentenceId = String(msg.payload.sentenceId ?? "");
      const rowIndex = liveCaptionMode ? 0 : resolveRowIndex(prev, sentenceId);
      const text = String(msg.payload.text ?? "");
      const transcriptLines = liveCaptionMode ? [text] : upsertLine(prev.transcriptLines, rowIndex, text);
      const translationLines = liveCaptionMode
        ? [prev.translationLines[0] ?? ""]
        : ensureLineLength(prev.translationLines, transcriptLines.length);
      const sentenceRowMap = sentenceId
        ? liveCaptionMode
          ? { [sentenceId]: 0 }
          : { ...prev.sentenceRowMap, [sentenceId]: rowIndex }
        : prev.sentenceRowMap;
      return trimConversationLines({
        ...prev,
        transcriptLines,
        translationLines,
        sentenceRowMap,
        pendingTranslationSentenceIds: sentenceId
          ? liveCaptionMode
            ? { [sentenceId]: true }
            : { ...prev.pendingTranslationSentenceIds, [sentenceId]: true }
          : prev.pendingTranslationSentenceIds,
        partialText: "",
        partialPhase: undefined,
        partialConfidence: undefined,
        partialTranslationText: "",
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      }, maxLines);
      }
    case "translation_final":
      {
      const sentenceId = String(msg.payload.sentenceId ?? "");
      const rowIndex = liveCaptionMode ? 0 : resolveRowIndex(prev, sentenceId);
      const translationLines = liveCaptionMode
        ? [String(msg.payload.text ?? "")]
        : upsertLine(prev.translationLines, rowIndex, String(msg.payload.text ?? ""));
      const transcriptLines = translationOnlyMode
        ? []
        : liveCaptionMode
          ? [prev.transcriptLines[0] ?? ""]
          : ensureLineLength(prev.transcriptLines, translationLines.length);
      const sentenceRowMap = sentenceId
        ? liveCaptionMode
          ? { [sentenceId]: 0 }
          : { ...prev.sentenceRowMap, [sentenceId]: rowIndex }
        : prev.sentenceRowMap;
      const pendingTranslationSentenceIds = { ...prev.pendingTranslationSentenceIds };
      if (sentenceId) {
        delete pendingTranslationSentenceIds[sentenceId];
      }
      return trimConversationLines({
        ...prev,
        transcriptLines,
        translationLines,
        sentenceRowMap,
        pendingTranslationSentenceIds,
        latencyMs: Number(msg.payload.latencyMs ?? prev.latencyMs)
      }, maxLines);
      }
    case "error":
      return { ...prev, lastError: String(msg.payload.message ?? "Unknown error") };
    default:
      return prev;
  }
}

function trimConversationLines(state: CaptureState, maxLines: number): CaptureState {
  const total = Math.max(state.transcriptLines.length, state.translationLines.length);
  if (total <= maxLines) {
    return state;
  }

  const cut = total - maxLines;
  const transcriptLines = state.transcriptLines.slice(cut);
  const translationLines = state.translationLines.slice(cut);
  const sentenceRowMap = Object.fromEntries(
    Object.entries(state.sentenceRowMap)
      .map(([sentenceId, rowIndex]) => [sentenceId, rowIndex - cut] as const)
      .filter(([, rowIndex]) => rowIndex >= 0)
  );
  const pendingTranslationSentenceIds = Object.fromEntries(
    Object.entries(state.pendingTranslationSentenceIds).filter(([sentenceId, pending]) => pending && sentenceId in sentenceRowMap)
  );

  return {
    ...state,
    transcriptLines,
    translationLines,
    sentenceRowMap,
    pendingTranslationSentenceIds
  };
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

function toPartialPhase(
  value: unknown,
  fallback?: "interim" | "refined"
): "interim" | "refined" | undefined {
  const v = String(value ?? "");
  if (v === "interim" || v === "refined") {
    return v;
  }
  return fallback;
}

function toFiniteNumber(value: unknown, fallback?: number): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}
