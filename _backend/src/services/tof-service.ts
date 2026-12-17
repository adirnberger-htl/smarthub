import { EventEmitter } from 'node:events';
import { DEFAULT_PRESENCE_CONFIG, PresenceConfig } from './presence-config.js';
import {
  AmbientBrightnessDTO,
  AmbientBrightnessResult,
  DEFAULT_AMBIENT_BRIGHTNESS,
} from './ambient-brightness.js';

export const TOF_STALE_MS = 2000;

export type TofControlMode = 'auto' | 'manual';

export const VALID_TOF_MODES: readonly TofControlMode[] = ['auto', 'manual'];

export type TofPresenceState =
  | 'SLEEPING'
  | 'PRE_WAKE'
  | 'ACTIVE'
  | 'GRACE'
  | 'ROUTINE'
  | 'COOLDOWN'
  | 'MANUAL';

export const VALID_TOF_STATES: readonly TofPresenceState[] = [
  'SLEEPING',
  'PRE_WAKE',
  'ACTIVE',
  'GRACE',
  'ROUTINE',
  'COOLDOWN',
  'MANUAL',
];

export interface TofDisplayCommand {
  id: number;
  mode: TofControlMode;
  displayOn: boolean | null;
}

export interface TofTelemetryInput {
  distanceCm: number | null;
  displayOn: boolean;
  sensorTimestamp?: string | null;
  mode?: TofControlMode | null;
  state?: TofPresenceState | null;
  graceRemainingS?: number | null;
  routineActive?: boolean;
  appliedConfigVersion?: number | null;
  config?: PresenceConfig;
  currentBrightness?: number | null;
  targetBrightness?: number;
  ambient?: AmbientBrightnessDTO;
}

export interface TofStateSnapshot {
  connected: boolean;
  distanceCm: number | null;
  displayOn: boolean | null;
  updatedAt: string | null;
  sensorTimestamp: string | null;
  watchers: number;
  mode: TofControlMode | null;
  state: TofPresenceState | null;
  graceRemainingS: number | null;
  routineActive: boolean;
  appliedConfigVersion: number | null;
  config: PresenceConfig;
  command: TofDisplayCommand;
  currentBrightness: number | null;
  targetBrightness: number;
  ambient: AmbientBrightnessDTO;
}

export class TofTelemetryService extends EventEmitter {
  private distanceCm: number | null = null;
  private displayOn: boolean | null = null;
  private updatedAt: string | null = null;
  private updatedAtMs: number | null = null;
  private sensorTimestamp: string | null = null;
  private watchers = 0;
  private mode: TofControlMode | null = null;
  private state: TofPresenceState | null = null;
  private graceRemainingS: number | null = null;
  private routineActive = false;
  private appliedConfigVersion: number | null = null;
  private config: PresenceConfig = { ...DEFAULT_PRESENCE_CONFIG };
  private commandId = 0;
  private commandMode: TofControlMode = 'auto';
  private commandDisplayOn: boolean | null = null;
  private currentBrightness: number | null = null;
  private targetBrightness: number = DEFAULT_PRESENCE_CONFIG.minBrightness;
  private ambient: AmbientBrightnessDTO = { ...DEFAULT_AMBIENT_BRIGHTNESS };
  private readonly staleThresholdMs: number;

  constructor(staleThresholdMs = TOF_STALE_MS) {
    super();
    this.staleThresholdMs = Math.max(100, Math.floor(staleThresholdMs));
    this.setMaxListeners(50);
  }

  public getCommand(): TofDisplayCommand {
    return {
      id: this.commandId,
      mode: this.commandMode,
      displayOn: this.commandDisplayOn,
    };
  }

  public getWatcherCount(): number {
    return this.watchers;
  }

  public incrementWatchers(): number {
    this.watchers += 1;
    return this.watchers;
  }

  public decrementWatchers(): number {
    this.watchers = Math.max(0, this.watchers - 1);
    return this.watchers;
  }

  public getConfig(): PresenceConfig {
    return { ...this.config };
  }

  public syncConfigSilently(config: PresenceConfig, ambientResult?: AmbientBrightnessResult): void {
    this.config = { ...config };
    if (ambientResult) {
      this.targetBrightness = ambientResult.targetBrightness;
      this.ambient = { ...ambientResult.ambient };
    }
  }

  public setConfig(
    config: PresenceConfig,
    ambientResult?: AmbientBrightnessResult,
    nowMs = Date.now()
  ): TofStateSnapshot {
    this.config = { ...config };
    if (ambientResult) {
      this.targetBrightness = ambientResult.targetBrightness;
      this.ambient = { ...ambientResult.ambient };
    }
    const snapshot = this.getSnapshot(nowMs);
    this.emitState(snapshot);
    return snapshot;
  }

  public updateAmbient(
    result: AmbientBrightnessResult,
    nowMs = Date.now()
  ): TofStateSnapshot | null {
    const changed =
      this.targetBrightness !== result.targetBrightness ||
      this.ambient.mode !== result.ambient.mode ||
      this.ambient.score !== result.ambient.score ||
      this.ambient.daylightScore !== result.ambient.daylightScore ||
      this.ambient.artificialScore !== result.ambient.artificialScore ||
      this.ambient.effectiveLux !== result.ambient.effectiveLux ||
      this.ambient.knxSource !== result.ambient.knxSource;

    this.targetBrightness = result.targetBrightness;
    this.ambient = { ...result.ambient };

    if (!changed) {
      return null;
    }

    const snapshot = this.getSnapshot(nowMs);
    this.emitState(snapshot);
    return snapshot;
  }

  public getSnapshot(nowMs = Date.now()): TofStateSnapshot {
    const connected =
      this.updatedAtMs !== null && nowMs - this.updatedAtMs <= this.staleThresholdMs;

    return {
      connected,
      distanceCm: this.distanceCm,
      displayOn: this.displayOn,
      updatedAt: this.updatedAt,
      sensorTimestamp: this.sensorTimestamp,
      watchers: this.watchers,
      mode: this.mode,
      state: this.state,
      graceRemainingS: this.graceRemainingS,
      routineActive: this.routineActive,
      appliedConfigVersion: this.appliedConfigVersion,
      config: { ...this.config },
      command: this.getCommand(),
      currentBrightness: this.currentBrightness,
      targetBrightness: this.targetBrightness,
      ambient: { ...this.ambient },
    };
  }

  public recordTelemetry(input: TofTelemetryInput, nowMs = Date.now()): TofStateSnapshot {
    this.distanceCm = input.distanceCm;
    this.displayOn = input.displayOn;
    this.updatedAtMs = nowMs;
    this.updatedAt = new Date(nowMs).toISOString();
    this.sensorTimestamp =
      typeof input.sensorTimestamp === 'string' && input.sensorTimestamp.trim().length > 0
        ? input.sensorTimestamp.trim()
        : null;

    if (input.mode !== undefined) {
      this.mode = input.mode;
    }
    if (input.state !== undefined) {
      this.state = input.state;
    }
    if (input.graceRemainingS !== undefined) {
      this.graceRemainingS = input.graceRemainingS;
    }
    if (typeof input.routineActive === 'boolean') {
      this.routineActive = input.routineActive;
    }
    if (input.appliedConfigVersion !== undefined) {
      this.appliedConfigVersion = input.appliedConfigVersion;
    }
    if (input.config) {
      this.config = { ...input.config };
    }
    if (input.currentBrightness !== undefined) {
      this.currentBrightness = input.currentBrightness;
    }
    if (typeof input.targetBrightness === 'number' && Number.isFinite(input.targetBrightness)) {
      this.targetBrightness = Math.round(input.targetBrightness);
    }
    if (input.ambient) {
      this.ambient = { ...input.ambient };
    }

    const snapshot = this.getSnapshot(nowMs);
    this.emitState(snapshot);
    return snapshot;
  }

  public setDisplayCommand(on: boolean, nowMs = Date.now()): TofDisplayCommand {
    this.commandId += 1;
    this.commandMode = 'manual';
    this.commandDisplayOn = on;
    const snapshot = this.getSnapshot(nowMs);
    this.emitState(snapshot);
    return this.getCommand();
  }

  public setAutoModeCommand(nowMs = Date.now()): TofDisplayCommand {
    this.commandId += 1;
    this.commandMode = 'auto';
    this.commandDisplayOn = null;
    const snapshot = this.getSnapshot(nowMs);
    this.emitState(snapshot);
    return this.getCommand();
  }

  public reset(): void {
    this.distanceCm = null;
    this.displayOn = null;
    this.updatedAt = null;
    this.updatedAtMs = null;
    this.sensorTimestamp = null;
    this.watchers = 0;
    this.mode = null;
    this.state = null;
    this.graceRemainingS = null;
    this.routineActive = false;
    this.appliedConfigVersion = null;
    this.config = { ...DEFAULT_PRESENCE_CONFIG };
    this.commandId = 0;
    this.commandMode = 'auto';
    this.commandDisplayOn = null;
    this.currentBrightness = null;
    this.targetBrightness = DEFAULT_PRESENCE_CONFIG.minBrightness;
    this.ambient = { ...DEFAULT_AMBIENT_BRIGHTNESS };
  }

  private emitState(snapshot: TofStateSnapshot): void {
    for (const listener of this.listeners('state')) {
      try {
        (listener as (state: TofStateSnapshot) => void)(snapshot);
      } catch {
        // Isolate broken SSE listeners so other watchers keep receiving updates
      }
    }
  }
}

export const globalTofService = new TofTelemetryService();
