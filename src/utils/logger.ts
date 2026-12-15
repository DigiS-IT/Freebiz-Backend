import fs from 'fs';
import path from 'path';

export type LogLevel = 'info' | 'warn' | 'error' | 'http';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
}

const MAX_LOG_ENTRIES = 500;
const logBuffer: LogEntry[] = [];
const logDir = path.resolve(process.cwd(), 'logs');
let consolePatched = false;

function ensureLogDir() {
  try {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
  } catch {
    // Ignore file-system errors in read-only environments
  }
}

function appendToBuffer(level: LogLevel, message: string) {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    message: message.trimEnd(),
  };
  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer.shift();
  }

  try {
    ensureLogDir();
    const line = `[${entry.timestamp}] [${level.toUpperCase()}] ${entry.message}\n`;
    fs.appendFile(path.join(logDir, 'app.log'), line, () => {});
    if (level === 'error') {
      fs.appendFile(path.join(logDir, 'error.log'), line, () => {});
    }
  } catch {
    // Ignore file write errors
  }
}

function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) {
        return arg.stack || arg.message;
      }
      if (typeof arg === 'object' && arg !== null) {
        try {
          return JSON.stringify(arg);
        } catch {
          return String(arg);
        }
      }
      return String(arg);
    })
    .join(' ');
}

/**
 * Patches console.log / console.warn / console.error once so every backend log
 * is timestamped, printed to stdout/stderr, and stored in the recent log buffer.
 */
export function initConsoleLogger() {
  if (consolePatched) return;
  consolePatched = true;

  const originalLog = console.log.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);

  console.log = (...args: unknown[]) => {
    appendToBuffer('info', formatArgs(args));
    originalLog(...args);
  };

  console.warn = (...args: unknown[]) => {
    appendToBuffer('warn', formatArgs(args));
    originalWarn(...args);
  };

  console.error = (...args: unknown[]) => {
    appendToBuffer('error', formatArgs(args));
    originalError(...args);
  };
}

export const morganStream = {
  write: (message: string) => {
    const trimmed = message.trim();
    if (!trimmed) return;
    appendToBuffer('http', trimmed);
    process.stdout.write(`[${new Date().toISOString()}] [HTTP] ${trimmed}\n`);
  },
};

export function getRecentLogs(options?: { limit?: number; level?: LogLevel }): LogEntry[] {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), MAX_LOG_ENTRIES);
  const filtered = options?.level
    ? logBuffer.filter((entry) => entry.level === options.level)
    : logBuffer;
  return filtered.slice(-limit);
}
