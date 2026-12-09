import { Router, Response } from 'express';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { globalKnxService } from '../services/knx-service.js';
import { globalCSARouter } from '../repo/csa-router.js';
import { getWeatherStatus } from '../repo/weather-repo.js';
import { getPlacesStatus } from '../repo/places-repo.js';
import { getCarRoutingStatus } from '../repo/car-router.js';
import { findGoogleAccountByUserId } from '../repo/auth-repo.js';
import { DevLogEntry, globalDevLogBuffer } from '../services/dev-log-buffer.js';

const router = Router();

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

  return res.json({
    timestamp: new Date().toISOString(),
    knx: knxStatus,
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

export default router;
