import { useEffect, useMemo, useRef, useState } from "react";
import { Toolbar } from "./components/Toolbar";
import { LivePanel } from "./components/LivePanel";
import { SettingsModal } from "./components/SettingsModal";
import { useEngineSocket } from "./hooks/useEngineSocket";
import type { AppSettings, AudioDevice } from "./types/contracts";

const SETTINGS_STORAGE_KEY = "lokal.live_translate.settings.v1";

const defaultSettings: AppSettings = {
  sourceLanguage: "en",
  targetLanguage: "es",
  whisperModel: "medium",
  translationModel: "Helsinki-NLP/opus-mt-en-es",
  computeMode: "cuda",
  transcriptionPreset: "custom",
  enableNlp: true,
  enableRawWhisper: false
};

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadPersistedSettings());
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [audioListening, setAudioListening] = useState(false);
  const [audioError, setAudioError] = useState<string | undefined>();
  const [isBooting, setIsBooting] = useState(true);
  const [isTogglingCapture, setIsTogglingCapture] = useState(false);
  const [uiActiveAudio, setUiActiveAudio] = useState(false);
  const idleHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { state, clear } = useEngineSocket(settings);

  useEffect(() => {
    persistSettings(settings);
  }, [settings]);

  useEffect(() => {
    const run = async () => {
      try {
        setIsBooting(true);
        await window.lokal.startBackends();
        const available = await window.lokal.listAudioDevices();
        setDevices(available);
        if (available.length > 0) {
          setDeviceId(available[0].id);
        }
      } catch (error) {
        setAudioError(error instanceof Error ? error.message : "Failed to start services");
      } finally {
        setIsBooting(false);
      }
    };

    void run();

    const off = window.lokal.onAudioStatus((event) => {
      setAudioListening(event.listening);
      setAudioError(event.error);
    });

    return () => {
      off();
      void window.lokal.stopBackends();
    };
  }, []);

  const listening = audioListening || state.listening;
  const activeAudio = Boolean(state.activeAudio);
  useEffect(() => {
    if (activeAudio) {
      if (idleHoldTimerRef.current) {
        clearTimeout(idleHoldTimerRef.current);
        idleHoldTimerRef.current = null;
      }
      setUiActiveAudio(true);
      return;
    }
    if (!listening) {
      setUiActiveAudio(false);
      return;
    }
    idleHoldTimerRef.current = setTimeout(() => {
      setUiActiveAudio(false);
      idleHoldTimerRef.current = null;
    }, 2200);
    return () => {
      if (idleHoldTimerRef.current) {
        clearTimeout(idleHoldTimerRef.current);
        idleHoldTimerRef.current = null;
      }
    };
  }, [activeAudio, listening]);
  useEffect(() => {
    void window.lokal.setAlwaysOnTop(listening);
    return () => {
      void window.lokal.setAlwaysOnTop(false);
    };
  }, [listening]);
  const controlsBusy = isBooting || isTogglingCapture;
  const busyLabel = isBooting
    ? "Starting services..."
    : isTogglingCapture
      ? listening
        ? "Stopping capture..."
        : "Starting capture..."
      : undefined;
  const transcriptText = useMemo(
    () => (settings.enableRawWhisper ? state.rawTranscriptLines.join("\n") : state.transcriptLines.join("\n")),
    [settings.enableRawWhisper, state.rawTranscriptLines, state.transcriptLines]
  );
  const translationText = useMemo(() => state.translationLines.join("\n"), [state.translationLines]);

  const handleToggleListening = async () => {
    if (controlsBusy) {
      return;
    }
    setAudioError(undefined);
    setIsTogglingCapture(true);
    try {
      if (listening) {
        await window.lokal.stopCapture();
      } else {
        await window.lokal.startCapture({ deviceId });
      }
    } catch (error) {
      setAudioError(error instanceof Error ? error.message : "Failed to toggle capture");
    } finally {
      setIsTogglingCapture(false);
    }
  };

  return (
    <main className="app-shell">
      <Toolbar
        devices={devices}
        selectedDevice={deviceId}
        sourceLanguage={settings.sourceLanguage}
        targetLanguage={settings.targetLanguage}
        listening={listening}
        busy={controlsBusy}
        busyLabel={busyLabel}
        onDeviceChange={setDeviceId}
        onSourceChange={(sourceLanguage) => setSettings((prev) => ({ ...prev, sourceLanguage }))}
        onTargetChange={(targetLanguage) => setSettings((prev) => ({ ...prev, targetLanguage }))}
        onToggleListening={() => void handleToggleListening()}
        onOpenSettings={() => setSettingsOpen(true)}
        onClear={clear}
      />

      <div className="grid">
        <LivePanel title="Live Transcription" text={transcriptText} partial={state.partialText} />
        <LivePanel title="Live Translation" text={translationText} partial={state.partialTranslationText} />
      </div>

      <footer className="status-bar">
        <span className={listening ? "status listening" : "status"}>
          {listening ? (uiActiveAudio ? "Listening..." : "Idle (no audio)") : "Idle"}
        </span>
        <span>
          {audioError ||
            state.lastError ||
            (isBooting
              ? "Initializing services..."
              : isTogglingCapture
                ? (listening ? "Stopping capture..." : "Starting capture...")
                : "") ||
            `${state.runtimeDevice ? `Mode: ${state.runtimeDevice}/${state.runtimeComputeType || "auto"} | ` : ""}Latency: ${state.latencyMs}ms`}
        </span>
      </footer>

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        transcriptionModelStatus={state.transcriptionModelStatus}
        translationModelStatus={state.translationModelStatus}
        onChange={setSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </main>
  );
}

function loadPersistedSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return defaultSettings;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const computeMode = parsed.computeMode === "cpu" || parsed.computeMode === "cuda" ? parsed.computeMode : defaultSettings.computeMode;
    const transcriptionPreset =
      parsed.transcriptionPreset === "ultra_fast" ||
      parsed.transcriptionPreset === "balanced" ||
      parsed.transcriptionPreset === "high_accuracy" ||
      parsed.transcriptionPreset === "custom"
        ? parsed.transcriptionPreset
        : defaultSettings.transcriptionPreset;
    return {
      sourceLanguage: typeof parsed.sourceLanguage === "string" && parsed.sourceLanguage ? parsed.sourceLanguage : defaultSettings.sourceLanguage,
      targetLanguage: typeof parsed.targetLanguage === "string" && parsed.targetLanguage ? parsed.targetLanguage : defaultSettings.targetLanguage,
      whisperModel: typeof parsed.whisperModel === "string" && parsed.whisperModel ? parsed.whisperModel : defaultSettings.whisperModel,
      translationModel:
        typeof parsed.translationModel === "string" && parsed.translationModel
          ? parsed.translationModel
          : defaultSettings.translationModel,
      computeMode,
      transcriptionPreset,
      enableNlp: typeof parsed.enableNlp === "boolean" ? parsed.enableNlp : defaultSettings.enableNlp,
      enableRawWhisper:
        typeof parsed.enableRawWhisper === "boolean" ? parsed.enableRawWhisper : defaultSettings.enableRawWhisper
    };
  } catch {
    return defaultSettings;
  }
}

function persistSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Best-effort only.
  }
}
