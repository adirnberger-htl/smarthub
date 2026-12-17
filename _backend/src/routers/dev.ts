import { timingSafeEqual } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { globalKnxService } from '../services/knx-service.js';
import { globalCSARouter } from '../repo/csa-router.js';
import { getWeatherStatus } from '../repo/weather-repo.js';
import { getPlacesStatus } from '../repo/places-repo.js';
import { getCarRoutingStatus } from '../repo/car-router.js';
import { findGoogleAccountByUserId } from '../repo/auth-repo.js';
import { DevLogEntry, globalDevLogBuffer } from '../services/dev-log-buffer.js';
import {
  globalTofService,
  TofControlMode,
  TofPresenceState,
  TofStateSnapshot,
  VALID_TOF_MODES,
  VALID_TOF_STATES,
} from '../services/tof-service.js';
import {
  getKioskPresenceConfig,
  isAnyRoutineActive,
  PresenceConfig,
} from '../services/presence-config.js';
import { globalDeviceService } from '../services/device-service.js';
import {
  AmbientBrightnessResult,
  computeAmbientBrightness,
} from '../services/ambient-brightness.js';

const router = Router();

function computeLiveAmbient(config: PresenceConfig): AmbientBrightnessResult {
  return computeAmbientBrightness(
    globalDeviceService.getEnvironment(),
    globalDeviceService.listDevices(),
    config
  );
}

const refreshAmbientFromDevices = () => {
  const result = computeLiveAmbient(globalTofService.getConfig());
  globalTofService.updateAmbient(result);
};

globalDeviceService.on('device-state', refreshAmbientFromDevices);
globalDeviceService.on('environment-state', refreshAmbientFromDevices);

function isValidTofToken(provided: unknown, expected: string): boolean {
  const raw = Array.isArray(provided) ? provided[0] : provided;
  if (typeof raw !== 'string' || raw.length === 0) return false;
  const providedBuf = Buffer.from(raw, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

function parseOptionalInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.floor(parsed);
}

router.get('/api/dev/status', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const googleAccount = findGoogleAccountByUserId(req.user.id);
  const knxStatus = globalKnxService.getConnectionStatus();
  const weatherStatus = getWeatherStatus();
  const placesStatus = getPlacesStatus();
  const carStatus = getCarRoutingStatus();
  const presenceConfig = getKioskPresenceConfig();
  const liveAmbient = computeLiveAmbient(presenceConfig);

  return res.json({
    timestamp: new Date().toISOString(),
    knx: knxStatus,
    tof: {
      ...globalTofService.getSnapshot(),
      config: presenceConfig,
      targetBrightness: liveAmbient.targetBrightness,
      ambient: liveAmbient.ambient,
    },
    apis: {
      backend: {
        status: 'ok',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      csaTransit: {
        status: globalCSARouter.ready ? 'ok' : 'loading',
        ready: globalCSARouter.ready,
        backend: 'csa-in-memory',
      },
      carRouting: carStatus,
      weather: weatherStatus,
      googlePlaces: placesStatus,
      googleAuth: {
        status: googleAccount ? 'ok' : 'not_connected',
        connected: Boolean(googleAccount),
        email: googleAccount?.email ?? null,
      },
    },
  });
});

router.get('/api/dev/logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const since = parseOptionalInt(req.query?.since);
  const limit = parseOptionalInt(req.query?.limit);

  return res.json(
    globalDevLogBuffer.getEntries({
      since: since !== undefined && since >= 0 ? since : undefined,
      limit,
    })
  );
});

router.get('/api/dev/logs/stream', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const querySince = parseOptionalInt(req.query?.since);
  const headerLastEventId = parseOptionalInt(req.headers?.['last-event-id']);
  const since =
    querySince !== undefined && querySince >= 0
      ? querySince
      : headerLastEventId !== undefined && headerLastEventId >= 0
        ? headerLastEventId
        : undefined;
  const limit = parseOptionalInt(req.query?.limit);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const backlog = globalDevLogBuffer.getEntries({ since, limit });
  res.write(`event: log-backlog\ndata: ${JSON.stringify(backlog)}\n\n`);

  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    globalDevLogBuffer.off('entry', onEntry);
  };

  const onEntry = (entry: DevLogEntry) => {
    if (closed || res.writableEnded) {
      cleanup();
      return;
    }
    try {
      res.write(`id: ${entry.id}\nevent: log-entry\ndata: ${JSON.stringify(entry)}\n\n`);
    } catch {
      cleanup();
    }
  };

  globalDevLogBuffer.on('entry', onEntry);

  heartbeat = setInterval(() => {
    if (closed || res.writableEnded) {
      cleanup();
      return;
    }
    try {
      res.write(': keep-alive\n\n');
    } catch {
      cleanup();
    }
  }, 20000);

  req.on('close', cleanup);
});

router.post('/api/dev/tof', (req: Request, res: Response) => {
  const expectedToken = (process.env.TOF_AGENT_TOKEN || '').trim();
  if (!expectedToken) {
    return res.status(503).json({ error: 'ToF agent token is not configured' });
  }

  if (!isValidTofToken(req.headers?.['x-tof-token'], expectedToken)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid telemetry payload' });
  }

  const {
    distanceCm,
    displayOn,
    sensorTimestamp,
    timestamp,
    mode,
    state,
    graceRemainingS,
    appliedConfigVersion,
    currentBrightness,
  } = body as Record<string, unknown>;

  if (typeof displayOn !== 'boolean') {
    return res.status(400).json({ error: 'Field "displayOn" must be a boolean' });
  }

  const validDistance =
    distanceCm === null ||
    (typeof distanceCm === 'number' && Number.isFinite(distanceCm) && distanceCm >= 0);

  if (!validDistance) {
    return res.status(400).json({ error: 'Field "distanceCm" must be a finite number or null' });
  }

  const rawTs = sensorTimestamp !== undefined ? sensorTimestamp : timestamp;
  if (rawTs !== undefined && rawTs !== null && typeof rawTs !== 'string') {
    return res.status(400).json({ error: 'Field "sensorTimestamp" must be a string when provided' });
  }

  let parsedMode: TofControlMode | null | undefined;
  if (mode !== undefined) {
    if (mode === null) {
      parsedMode = null;
    } else if (typeof mode === 'string' && VALID_TOF_MODES.includes(mode as TofControlMode)) {
      parsedMode = mode as TofControlMode;
    } else {
      return res.status(400).json({ error: 'Field "mode" must be "auto", "manual", or null' });
    }
  }

  let parsedState: TofPresenceState | null | undefined;
  if (state !== undefined) {
    if (state === null) {
      parsedState = null;
    } else if (typeof state === 'string' && VALID_TOF_STATES.includes(state as TofPresenceState)) {
      parsedState = state as TofPresenceState;
    } else {
      return res.status(400).json({ error: 'Field "state" must be a valid presence state or null' });
    }
  }

  let parsedGraceRemainingS: number | null | undefined;
  if (graceRemainingS !== undefined) {
    if (graceRemainingS === null) {
      parsedGraceRemainingS = null;
    } else if (
      typeof graceRemainingS === 'number' &&
      Number.isFinite(graceRemainingS) &&
      graceRemainingS >= 0
    ) {
      parsedGraceRemainingS = Math.round(graceRemainingS * 10) / 10;
    } else {
      return res.status(400).json({ error: 'Field "graceRemainingS" must be a non-negative number or null' });
    }
  }

  let parsedAppliedConfigVersion: number | null | undefined;
  if (appliedConfigVersion !== undefined) {
    if (appliedConfigVersion === null) {
      parsedAppliedConfigVersion = null;
    } else if (
      typeof appliedConfigVersion === 'number' &&
      Number.isFinite(appliedConfigVersion) &&
      appliedConfigVersion >= 0
    ) {
      parsedAppliedConfigVersion = Math.floor(appliedConfigVersion);
    } else {
      return res.status(400).json({ error: 'Field "appliedConfigVersion" must be a non-negative integer or null' });
    }
  }

  let parsedCurrentBrightness: number | null | undefined;
  if (currentBrightness !== undefined) {
    if (currentBrightness === null) {
      parsedCurrentBrightness = null;
    } else if (
      typeof currentBrightness === 'number' &&
      Number.isFinite(currentBrightness) &&
      currentBrightness >= 0 &&
      currentBrightness <= 100
    ) {
      parsedCurrentBrightness = Math.round(currentBrightness);
    } else {
      return res.status(400).json({ error: 'Field "currentBrightness" must be a number between 0 and 100 or null' });
    }
  }

  const config = getKioskPresenceConfig();
  const routineActive = isAnyRoutineActive();
  const ambientResult = computeLiveAmbient(config);

  globalTofService.recordTelemetry({
    distanceCm: distanceCm as number | null,
    displayOn,
    sensorTimestamp: typeof rawTs === 'string' ? rawTs : null,
    mode: parsedMode,
    state: parsedState,
    graceRemainingS: parsedGraceRemainingS,
    routineActive,
    appliedConfigVersion: parsedAppliedConfigVersion,
    config,
    currentBrightness: parsedCurrentBrightness,
    targetBrightness: ambientResult.targetBrightness,
    ambient: ambientResult.ambient,
  });

  return res.json({
    ok: true,
    watchers: globalTofService.getWatcherCount(),
    command: globalTofService.getCommand(),
    routineActive,
    config,
    targetBrightness: ambientResult.targetBrightness,
    ambient: ambientResult.ambient,
  });
});

router.get('/api/dev/tof/stream', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  globalTofService.incrementWatchers();

  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    globalTofService.off('state', onState);
    globalTofService.decrementWatchers();
  };

  const onState = (snapshot: TofStateSnapshot) => {
    if (closed || res.writableEnded) {
      cleanup();
      return;
    }
    try {
      res.write(`event: tof-state\ndata: ${JSON.stringify(snapshot)}\n\n`);
    } catch {
      cleanup();
    }
  };

  try {
    const config = getKioskPresenceConfig();
    const ambientResult = computeLiveAmbient(config);
    globalTofService.syncConfigSilently(config, ambientResult);
    const initialSnapshot: TofStateSnapshot = {
      ...globalTofService.getSnapshot(),
      config,
      routineActive: isAnyRoutineActive(),
      targetBrightness: ambientResult.targetBrightness,
      ambient: ambientResult.ambient,
    };
    res.write(`event: tof-state\ndata: ${JSON.stringify(initialSnapshot)}\n\n`);
  } catch {
    cleanup();
    return;
  }

  globalTofService.on('state', onState);

  heartbeat = setInterval(() => {
    if (closed || res.writableEnded) {
      cleanup();
      return;
    }
    try {
      res.write(': keep-alive\n\n');
    } catch {
      cleanup();
    }
  }, 20000);

  req.on('close', cleanup);
});

router.post('/api/dev/tof/display', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Payload must include boolean "on" or "mode": "auto"' });
  }

  const record = body as Record<string, unknown>;
  if (typeof record.on === 'boolean') {
    const command = globalTofService.setDisplayCommand(record.on);
    return res.json({
      ok: true,
      command,
    });
  }

  if (record.mode === 'auto' && record.on === undefined) {
    const command = globalTofService.setAutoModeCommand();
    return res.json({
      ok: true,
      command,
    });
  }

  return res.status(400).json({ error: 'Payload must include boolean "on" or "mode": "auto"' });
});

export default router;
