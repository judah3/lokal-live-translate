import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type WebSocket from "ws";

interface PythonEngineOptions {
  workingDir: string;
}

export class PythonEngineProcess {
  private child: ChildProcessWithoutNullStreams | null = null;

  constructor(private readonly options: PythonEngineOptions) {}

  async start(): Promise<void> {
    if (this.child) {
      return;
    }

    const pythonBin = this.resolvePythonExecutable();
    this.child = spawn(pythonBin, ["-m", "app.main"], {
      cwd: this.options.workingDir,
      env: process.env,
      stdio: "pipe"
    });

    this.child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      if (text.trim()) {
        process.stderr.write(`[python] ${text}`);
      }
    });

    this.child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      if (text.trim()) {
        process.stdout.write(`[python] ${text}`);
      }
    });

    this.child.on("exit", () => {
      this.child = null;
    });

    await this.waitUntilReady();
  }

  async stop(): Promise<void> {
    if (!this.child) {
      return;
    }
    this.child.kill();
    this.child = null;
  }

  async sendControl(message: Record<string, unknown>): Promise<void> {
    const ws = await import("ws");
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        await new Promise<void>((resolve, reject) => {
          const socket = new ws.WebSocket("ws://127.0.0.1:8765/ws");
          socket.on("open", () => {
            socket.send(JSON.stringify(message));
            socket.close();
            resolve();
          });
          socket.on("error", (err: Error) => reject(err));
        });
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("Unknown websocket error");
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    throw lastError ?? new Error("Failed to send control message");
  }

  private async waitUntilReady(): Promise<void> {
    const ws = await import("ws");
    const start = Date.now();
    while (Date.now() - start < 30000) {
      try {
        await new Promise<void>((resolve, reject) => {
          const socket: WebSocket = new ws.WebSocket("ws://127.0.0.1:8765/ws");
          socket.on("open", () => {
            socket.close();
            resolve();
          });
          socket.on("error", reject);
        });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    throw new Error("Python engine did not become ready in time.");
  }

  private resolvePythonExecutable(): string {
    const venvPython = path.join(this.options.workingDir, ".venv", "Scripts", "python.exe");
    if (existsSync(venvPython)) {
      return venvPython;
    }
    return "python";
  }
}
