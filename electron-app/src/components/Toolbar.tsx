import React from "react";
import type { AudioDevice } from "../types/contracts";

interface ToolbarProps {
  devices: AudioDevice[];
  selectedDevice: string;
  sourceLanguage: string;
  targetLanguage: string;
  listening: boolean;
  busy?: boolean;
  busyLabel?: string;
  onDeviceChange: (deviceId: string) => void;
  onSourceChange: (lang: string) => void;
  onTargetChange: (lang: string) => void;
  onToggleListening: () => void;
  onOpenSettings: () => void;
  onClear: () => void;
}

const languages = ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "zh"];

export function Toolbar(props: ToolbarProps) {
  const busy = Boolean(props.busy);

  return (
    <div className="toolbar">
      {props.busyLabel ? <div className="toolbar-status">{props.busyLabel}</div> : null}
      <label>
        Output Device
        <select
          value={props.selectedDevice}
          onChange={(e) => props.onDeviceChange(e.target.value)}
          disabled={busy}
        >
          {props.devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Translate from
        <select
          value={props.sourceLanguage}
          onChange={(e) => props.onSourceChange(e.target.value)}
          disabled={busy}
        >
          {languages.map((lang) => (
            <option key={lang} value={lang}>
              {lang}
            </option>
          ))}
        </select>
      </label>
      <label>
        Translate to
        <select
          value={props.targetLanguage}
          onChange={(e) => props.onTargetChange(e.target.value)}
          disabled={busy}
        >
          {languages.map((lang) => (
            <option key={lang} value={lang}>
              {lang}
            </option>
          ))}
        </select>
      </label>
      <button
        className={`btn ${props.listening ? "stop" : "start"}`}
        onClick={props.onToggleListening}
        disabled={busy}
      >
        {busy ? (props.listening ? "Stopping..." : "Starting...") : props.listening ? "Stop Listening" : "Start Listening"}
      </button>
      <button className="btn settings" onClick={props.onOpenSettings} disabled={busy}>
        Settings
      </button>
      <button className="btn clear" onClick={props.onClear} disabled={busy}>
        Clear
      </button>
    </div>
  );
}
