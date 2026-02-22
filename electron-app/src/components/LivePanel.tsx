import React, { useEffect, useRef } from "react";

const MAX_RENDERED_LINES = 220;

interface PanelProps {
  title: string;
  lines: string[];
  partial?: string;
}

export function LivePanel({ title, lines, partial }: PanelProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const hiddenCount = Math.max(0, lines.length - MAX_RENDERED_LINES);
  const visibleLines = hiddenCount > 0 ? lines.slice(lines.length - MAX_RENDERED_LINES) : lines;

  useEffect(() => {
    if (!bodyRef.current) {
      return;
    }
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [lines, partial]);

  return (
    <section className="panel">
      <header className="panel-header">{title}</header>
      <div className="panel-body" ref={bodyRef}>
        {hiddenCount > 0 ? (
          <p className="panel-meta">Showing latest {visibleLines.length} lines ({hiddenCount} older hidden)</p>
        ) : null}
        <p className="panel-text">{visibleLines.length > 0 ? visibleLines.join("\n") : "Waiting for input..."}</p>
        {partial ? <p className="panel-partial">{partial}</p> : null}
      </div>
    </section>
  );
}
