import { Router, Response } from 'express';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { getSettings, upsertSettings } from '../repo/settings-repo.js';
import {
  bumpPresenceVersion,
  sanitizePresenceConfig,
} from '../services/presence-config.js';
import { globalTofService } from '../services/tof-service.js';
import { globalDeviceService } from '../services/device-service.js';
import { computeAmbientBrightness } from '../services/ambient-brightness.js';

const router = Router();

router.get('/api/settings', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const settings = getSettings(req.user.id);
  const presence = sanitizePresenceConfig(settings.presence);
  res.json({ ...settings, presence });
});

router.put('/api/settings', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const current = getSettings(req.user.id);
  const incoming: Record<string, unknown> =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? { ...(req.body as Record<string, unknown>) }
      : {};

  let updatedPresence = null;
  if ('presence' in incoming && incoming.presence !== undefined) {
    const prevPresence = sanitizePresenceConfig(current.presence);
    const nextVersion = bumpPresenceVersion(prevPresence.version);
    updatedPresence = sanitizePresenceConfig(incoming.presence, {
      ...prevPresence,
      version: nextVersion,
    });
    updatedPresence.version = nextVersion;
    incoming.presence = updatedPresence;
  }

  const saved = upsertSettings(req.user.id, incoming);
  const presence = updatedPresence ?? sanitizePresenceConfig(saved.presence);
  if (updatedPresence) {
    const ambientResult = computeAmbientBrightness(
      globalDeviceService.getEnvironment(),
      globalDeviceService.listDevices(),
      presence
    );
    globalTofService.setConfig(presence, ambientResult);
  }
  res.json({ ...saved, presence });
});

export default router;
