import { getDb } from '../db/sqlite.js';
import { listRoutines } from '../repo/routines-repo.js';

export interface PresenceConfig {
  version: number;
  enabled: boolean;
  activeDistanceCm: number;
  preWakeDistanceCm: number;
  preWakeAbortMs: number;
  graceSeconds: number;
  cooldownSeconds: number;
  routineWakeEnabled: boolean;
  roiWidth: number;
  roiHeight: number;
  roiOffsetX: number;
  roiOffsetY: number;
  wakeFadeEnabled: boolean;
  wakeFadeDurationMs: number;
  autoBrightnessEnabled: boolean;
  minBrightness: number;
  maxBrightness: number;
  manualBrightness: number;
}

export const PRESENCE_LIMITS = {
  activeDistanceCm: { min: 30, max: 350 },
  preWakeDistanceCm: { max: 400 },
  preWakeAbortMs: { min: 1000, max: 2500 },
  graceSeconds: { min: 5, max: 300 },
  cooldownSeconds: { min: 3, max: 30 },
  roiWidth: { min: 4, max: 16 },
  roiHeight: { min: 4, max: 16 },
  roiOffsetX: { min: -6, max: 6 },
  roiOffsetY: { min: -6, max: 6 },
  wakeFadeDurationMs: { min: 0, max: 2500 },
  minBrightness: { min: 0, max: 80 },
  maxBrightness: { max: 100 },
  manualBrightness: { min: 0, max: 100 },
} as const;

export const DEFAULT_PRESENCE_CONFIG: Readonly<PresenceConfig> = {
  version: 0,
  enabled: true,
  activeDistanceCm: 200,
  preWakeDistanceCm: 350,
  preWakeAbortMs: 2000,
  graceSeconds: 45,
  cooldownSeconds: 5,
  routineWakeEnabled: true,
  roiWidth: 16,
  roiHeight: 16,
  roiOffsetX: 0,
  roiOffsetY: 0,
  wakeFadeEnabled: true,
  wakeFadeDurationMs: 1000,
  autoBrightnessEnabled: true,
  minBrightness: 8,
  maxBrightness: 92,
  manualBrightness: 45,
};

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function parseBool(value: unknown, fallback: number | boolean): boolean {
  if (typeof value === 'boolean') return value;
  return Boolean(fallback);
}

export function bumpPresenceVersion(previousVersion?: number, nowMs = Date.now()): number {
  const prev =
    typeof previousVersion === 'number' && Number.isFinite(previousVersion) && previousVersion >= 0
      ? Math.floor(previousVersion)
      : 0;
  return Math.max(prev + 1, Math.floor(nowMs));
}

export function sanitizePresenceConfig(
  raw: unknown,
  fallback: Partial<PresenceConfig> = {}
): PresenceConfig {
  const base: PresenceConfig = {
    ...DEFAULT_PRESENCE_CONFIG,
    ...fallback,
  };
  const input =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const rawVersion = input.version;
  const version =
    typeof rawVersion === 'number' && Number.isFinite(rawVersion) && rawVersion >= 0
      ? Math.floor(rawVersion)
      : Math.max(0, Math.floor(base.version));

  const activeDistanceCm = clampInt(
    input.activeDistanceCm,
    PRESENCE_LIMITS.activeDistanceCm.min,
    PRESENCE_LIMITS.activeDistanceCm.max,
    clampInt(
      base.activeDistanceCm,
      PRESENCE_LIMITS.activeDistanceCm.min,
      PRESENCE_LIMITS.activeDistanceCm.max,
      DEFAULT_PRESENCE_CONFIG.activeDistanceCm
    )
  );

  const preWakeDistanceCm = clampInt(
    input.preWakeDistanceCm,
    activeDistanceCm,
    PRESENCE_LIMITS.preWakeDistanceCm.max,
    Math.max(
      activeDistanceCm,
      clampInt(
        base.preWakeDistanceCm,
        activeDistanceCm,
        PRESENCE_LIMITS.preWakeDistanceCm.max,
        DEFAULT_PRESENCE_CONFIG.preWakeDistanceCm
      )
    )
  );

  const minBrightness = clampInt(
    input.minBrightness,
    PRESENCE_LIMITS.minBrightness.min,
    PRESENCE_LIMITS.minBrightness.max,
    clampInt(
      base.minBrightness,
      PRESENCE_LIMITS.minBrightness.min,
      PRESENCE_LIMITS.minBrightness.max,
      DEFAULT_PRESENCE_CONFIG.minBrightness
    )
  );

  const maxBrightness = clampInt(
    input.maxBrightness,
    minBrightness,
    PRESENCE_LIMITS.maxBrightness.max,
    Math.max(
      minBrightness,
      clampInt(
        base.maxBrightness,
        minBrightness,
        PRESENCE_LIMITS.maxBrightness.max,
        DEFAULT_PRESENCE_CONFIG.maxBrightness
      )
    )
  );

  return {
    version,
    enabled: parseBool(input.enabled, base.enabled),
    activeDistanceCm,
    preWakeDistanceCm,
    preWakeAbortMs: clampInt(
      input.preWakeAbortMs,
      PRESENCE_LIMITS.preWakeAbortMs.min,
      PRESENCE_LIMITS.preWakeAbortMs.max,
      base.preWakeAbortMs
    ),
    graceSeconds: clampInt(
      input.graceSeconds,
      PRESENCE_LIMITS.graceSeconds.min,
      PRESENCE_LIMITS.graceSeconds.max,
      base.graceSeconds
    ),
    cooldownSeconds: clampInt(
      input.cooldownSeconds,
      PRESENCE_LIMITS.cooldownSeconds.min,
      PRESENCE_LIMITS.cooldownSeconds.max,
      base.cooldownSeconds
    ),
    routineWakeEnabled: parseBool(input.routineWakeEnabled, base.routineWakeEnabled),
    roiWidth: clampInt(
      input.roiWidth,
      PRESENCE_LIMITS.roiWidth.min,
      PRESENCE_LIMITS.roiWidth.max,
      base.roiWidth
    ),
    roiHeight: clampInt(
      input.roiHeight,
      PRESENCE_LIMITS.roiHeight.min,
      PRESENCE_LIMITS.roiHeight.max,
      base.roiHeight
    ),
    roiOffsetX: clampInt(
      input.roiOffsetX,
      PRESENCE_LIMITS.roiOffsetX.min,
      PRESENCE_LIMITS.roiOffsetX.max,
      base.roiOffsetX
    ),
    roiOffsetY: clampInt(
      input.roiOffsetY,
      PRESENCE_LIMITS.roiOffsetY.min,
      PRESENCE_LIMITS.roiOffsetY.max,
      base.roiOffsetY
    ),
    wakeFadeEnabled: parseBool(input.wakeFadeEnabled, base.wakeFadeEnabled),
    wakeFadeDurationMs: clampInt(
      input.wakeFadeDurationMs,
      PRESENCE_LIMITS.wakeFadeDurationMs.min,
      PRESENCE_LIMITS.wakeFadeDurationMs.max,
      base.wakeFadeDurationMs
    ),
    autoBrightnessEnabled: parseBool(input.autoBrightnessEnabled, base.autoBrightnessEnabled),
    minBrightness,
    maxBrightness,
    manualBrightness: clampInt(
      input.manualBrightness,
      PRESENCE_LIMITS.manualBrightness.min,
      PRESENCE_LIMITS.manualBrightness.max,
      base.manualBrightness
    ),
  };
}

export function resolveKioskUserId(): string | null {
  const envUserId = (process.env.KIOSK_USER_ID || '').trim();
  if (envUserId.length > 0) {
    return envUserId;
  }

  try {
    const db = getDb();
    const settingsRow = db
      .prepare('SELECT user_id FROM user_settings ORDER BY updated_at DESC LIMIT 1')
      .get() as { user_id: string } | undefined;
    if (settingsRow?.user_id) {
      return settingsRow.user_id;
    }

    const routineRow = db
      .prepare('SELECT user_id FROM routines ORDER BY updated_at DESC LIMIT 1')
      .get() as { user_id: string } | undefined;
    if (routineRow?.user_id) {
      return routineRow.user_id;
    }

    const userRow = db
      .prepare('SELECT id FROM users ORDER BY created_at ASC LIMIT 1')
      .get() as { id: string } | undefined;
    return userRow?.id ?? null;
  } catch {
    return null;
  }
}

export function getKioskPresenceConfig(): PresenceConfig {
  try {
    const userId = resolveKioskUserId();
    if (!userId) {
      return { ...DEFAULT_PRESENCE_CONFIG };
    }
    const db = getDb();
    const row = db
      .prepare('SELECT settings_json FROM user_settings WHERE user_id = ?')
      .get(userId) as { settings_json: string } | undefined;
    if (!row?.settings_json) {
      return { ...DEFAULT_PRESENCE_CONFIG };
    }
    const parsed = JSON.parse(row.settings_json) as Record<string, unknown>;
    return sanitizePresenceConfig(parsed?.presence);
  } catch {
    return { ...DEFAULT_PRESENCE_CONFIG };
  }
}

export function getLocalDayAndTime(
  date: Date,
  timeZone = process.env.SMARTHUB_TIMEZONE || 'Europe/Berlin'
): { dayOfWeek: number; timeHHMM: string } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  let hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  if (hour === '24') {
    hour = '00';
  }

  return {
    dayOfWeek: WEEKDAY_MAP[weekday] ?? 0,
    timeHHMM: `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`,
  };
}

export function isRoutineWindowActive(
  routine: { startTime: string; endTime: string; days: number[] },
  dayOfWeek: number,
  timeHHMM: string
): boolean {
  if (!Array.isArray(routine.days) || !routine.days.includes(dayOfWeek)) {
    return false;
  }

  const start = routine.startTime || '00:00';
  const end = routine.endTime || '23:59';

  if (start <= end) {
    return timeHHMM >= start && timeHHMM <= end;
  }
  return timeHHMM >= start || timeHHMM <= end;
}

export function isAnyRoutineActive(options?: {
  now?: Date;
  timeZone?: string;
  userId?: string | null;
}): boolean {
  try {
    const now = options?.now ?? new Date();
    const timeZone = options?.timeZone || process.env.SMARTHUB_TIMEZONE || 'Europe/Berlin';
    const userId = options?.userId !== undefined ? options.userId : resolveKioskUserId();

    const db = getDb();
    let routines: Array<{ startTime: string; endTime: string; days: number[] }> = [];

    if (userId) {
      routines = listRoutines(userId);
    }

    if (routines.length === 0 && !options?.userId && !(process.env.KIOSK_USER_ID || '').trim()) {
      const userCountRow = db
        .prepare('SELECT COUNT(DISTINCT user_id) as cnt FROM routines')
        .get() as { cnt: number } | undefined;
      if (userCountRow && userCountRow.cnt === 1) {
        const onlyUser = db
          .prepare('SELECT DISTINCT user_id FROM routines LIMIT 1')
          .get() as { user_id: string } | undefined;
        if (onlyUser?.user_id) {
          routines = listRoutines(onlyUser.user_id);
        }
      }
    }

    if (routines.length === 0) {
      return false;
    }

    const { dayOfWeek, timeHHMM } = getLocalDayAndTime(now, timeZone);
    return routines.some((routine) => isRoutineWindowActive(routine, dayOfWeek, timeHHMM));
  } catch {
    return false;
  }
}
