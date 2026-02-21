import React, { useEffect, useRef } from "react";

interface PanelProps {
  title: string;
  text: string;
  partial?: string;
}

export function LivePanel({ title, text, partial }: PanelProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!bodyRef.current) {
      return;
    }
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [text, partial]);

  return (
    <section className="panel">
      <header className="panel-header">{title}</header>
      <div className="panel-body" ref={bodyRef}>
        <p className="panel-text">{text || "Waiting for input..."}</p>
        {partial ? <p className="panel-partial">{partial}</p> : null}
      </div>
    </section>
  );
}
