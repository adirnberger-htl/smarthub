import { EventEmitter } from 'node:events';
import { inspect } from 'node:util';

export type DevLogLevel = 'info' | 'warn' | 'error';

export interface DevLogEntry {
  id: number;
  timestamp: string;
  level: DevLogLevel;
  message: string;
}

export interface DevLogQueryOptions {
  since?: number;
  limit?: number;
}

export interface DevLogQueryResult {
  entries: DevLogEntry[];
  latestId: number;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_LIMIT = 80;
const MAX_MESSAGE_LENGTH = 1000;

function formatSingleArg(arg: unknown): string {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg instanceof Error) {
    return arg.stack || `${arg.name}: ${arg.message}`;
  }
  if (
    arg === null ||
    arg === undefined ||
    typeof arg === 'number' ||
    typeof arg === 'boolean' ||
    typeof arg === 'bigint' ||
    typeof arg === 'symbol'
  ) {
    return String(arg);
  }
  try {
    return inspect(arg, {
      depth: 3,
      maxArrayLength: 20,
      maxStringLength: 200,
      breakLength: Infinity,
      compact: true,
    });
  } catch {
    return '[Unserializable]';
  }
}

export function formatLogMessage(args: unknown[], maxLength = MAX_MESSAGE_LENGTH): string {
  const joined = args
    .map(formatSingleArg)
    .join(' ')
    .replace(/\r\n?/g, '\n')
    .trimEnd();

  if (joined.length <= maxLength) {
    return joined;
  }
  return `${joined.slice(0, Math.max(0, maxLength - 1))}…`;
}

export class DevLogBuffer extends EventEmitter {
  private readonly maxEntries: number;
  private readonly maxMessageLength: number;
  private entries: DevLogEntry[] = [];
  private nextId = 1;
  private isCapturing = false;
  private restoreConsole: (() => void) | null = null;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES, maxMessageLength = MAX_MESSAGE_LENGTH) {
    super();
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.maxMessageLength = Math.max(32, Math.floor(maxMessageLength));
    this.setMaxListeners(50);
  }

  public getCapacity(): number {
    return this.maxEntries;
  }

  public getLatestId(): number {
    return this.nextId - 1;
  }

  public append(level: DevLogLevel, args: unknown[]): DevLogEntry {
    const entry: DevLogEntry = {
      id: this.nextId++,
      timestamp: new Date().toISOString(),
      level,
      message: formatLogMessage(args, this.maxMessageLength),
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    for (const listener of this.listeners('entry')) {
      try {
        (listener as (item: DevLogEntry) => void)(entry);
      } catch {
        // Isolate listener failures so console logging never breaks
      }
    }

    return entry;
  }

  public getEntries(options: DevLogQueryOptions = {}): DevLogQueryResult {
    const rawLimit = options.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(this.maxEntries, Math.max(1, Math.floor(rawLimit)))
        : Math.min(this.maxEntries, DEFAULT_LIMIT);

    const rawSince = options.since;
    const hasSince =
      typeof rawSince === 'number' && Number.isFinite(rawSince) && rawSince >= 0;

    let filtered = this.entries;
    if (hasSince) {
      const sinceId = Math.floor(rawSince);
      filtered = this.entries.filter((entry) => entry.id > sinceId);
    }

    const sliced = filtered.length > limit ? filtered.slice(-limit) : filtered.slice();
    return {
      entries: sliced,
      latestId: this.getLatestId(),
    };
  }

  public clear(resetIds = false): void {
    this.entries = [];
    if (resetIds) {
      this.nextId = 1;
    }
  }

  public installConsoleCapture(targetConsole: Pick<Console, 'log' | 'warn' | 'error'> = console): () => void {
    if (this.restoreConsole) {
      return this.restoreConsole;
    }

    const origLog = targetConsole.log.bind(targetConsole);
    const origWarn = targetConsole.warn.bind(targetConsole);
    const origError = targetConsole.error.bind(targetConsole);

    const wrap = (
      level: DevLogLevel,
      original: (...args: unknown[]) => void
    ) => {
      return (...args: unknown[]) => {
        original(...args);
        if (this.isCapturing) return;
        this.isCapturing = true;
        try {
          this.append(level, args);
        } finally {
          this.isCapturing = false;
        }
      };
    };

    targetConsole.log = wrap('info', origLog);
    targetConsole.warn = wrap('warn', origWarn);
    targetConsole.error = wrap('error', origError);

    const uninstall = () => {
      if (this.restoreConsole !== uninstall) return;
      targetConsole.log = origLog;
      targetConsole.warn = origWarn;
      targetConsole.error = origError;
      this.restoreConsole = null;
    };

    this.restoreConsole = uninstall;
    return uninstall;
  }

  public uninstallConsoleCapture(): void {
    this.restoreConsole?.();
  }
}

export const globalDevLogBuffer = new DevLogBuffer(DEFAULT_MAX_ENTRIES, MAX_MESSAGE_LENGTH);

export function installDevLogCapture(): () => void {
  return globalDevLogBuffer.installConsoleCapture(console);
}
