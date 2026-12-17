import type { KnxEnvironmentDTO, SmartDeviceDTO } from '../repo/device-repo.js';
import type { PresenceConfig } from './presence-config.js';

export type AmbientBrightnessMode = 'auto' | 'manual';

export interface AmbientBrightnessDTO {
  mode: AmbientBrightnessMode;
  score: number;
  daylightScore: number;
  artificialScore: number;
  effectiveLux: number;
  knxSource: 'knx' | 'fallback';
}

export interface AmbientBrightnessResult {
  targetBrightness: number;
  ambient: AmbientBrightnessDTO;
}

export const AMBIENT_MODEL_WEIGHTS = {
  southWindow: 1.0,
  westWindow: 0.45,
  blindSlatTransmittance: 0.45,
  unknownBlindOpenness: 0.5,
  luxReferenceMax: 50000,
  fallbackMaxElevationDeg: 45,
  fallbackMaxScore: 0.65,
  ceilingLight: 0.78,
  deskLight: 0.55,
  roomLeds: 0.1,
  secondLightBlend: 0.15,
  crossSourceBlend: 0.18,
} as const;

export const DEFAULT_AMBIENT_BRIGHTNESS: Readonly<AmbientBrightnessDTO> = {
  mode: 'auto',
  score: 0,
  daylightScore: 0,
  artificialScore: 0,
  effectiveLux: 0,
  knxSource: 'fallback',
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundScore(value: number): number {
  return Math.round(clamp(value, 0, 1) * 1000) / 1000;
}

export function computeBlindOpenness(blind?: SmartDeviceDTO): number {
  const heightPos = blind?.state?.heightPos;
  if (typeof heightPos !== 'number' || !Number.isFinite(heightPos)) {
    return AMBIENT_MODEL_WEIGHTS.unknownBlindOpenness;
  }

  const h = clamp(heightPos, 0, 100);
  const rawSlat = blind?.state?.slatAngle;
  const s = typeof rawSlat === 'number' && Number.isFinite(rawSlat) ? clamp(rawSlat, 0, 100) : 0;

  const openness =
    1 - h / 100 + (h / 100) * (1 - s / 100) * AMBIENT_MODEL_WEIGHTS.blindSlatTransmittance;
  return clamp(openness, 0, 1);
}

export function computeAmbientBrightness(
  env: Pick<KnxEnvironmentDTO, 'luxSouth' | 'luxWest' | 'sunElevation' | 'source'>,
  devices: readonly SmartDeviceDTO[],
  config: Pick<
    PresenceConfig,
    'autoBrightnessEnabled' | 'minBrightness' | 'maxBrightness' | 'manualBrightness'
  >
): AmbientBrightnessResult {
  const byId = new Map<string, SmartDeviceDTO>();
  for (const device of devices) {
    byId.set(device.id, device);
  }

  const openSouth = computeBlindOpenness(byId.get('blind-south'));
  const openWest = computeBlindOpenness(byId.get('blind-west'));
  const knxSource: 'knx' | 'fallback' = env.source === 'knx' ? 'knx' : 'fallback';

  let effectiveLux = 0;
  let daylightRaw = 0;

  if (knxSource === 'knx') {
    const luxSouth = Math.max(0, Number.isFinite(env.luxSouth) ? env.luxSouth : 0);
    const luxWest = Math.max(0, Number.isFinite(env.luxWest) ? env.luxWest : 0);
    effectiveLux =
      luxSouth * openSouth * AMBIENT_MODEL_WEIGHTS.southWindow +
      luxWest * openWest * AMBIENT_MODEL_WEIGHTS.westWindow;
    daylightRaw = clamp(
      Math.log10(1 + effectiveLux) / Math.log10(1 + AMBIENT_MODEL_WEIGHTS.luxReferenceMax),
      0,
      1
    );
  } else {
    const elevation = Number.isFinite(env.sunElevation) ? env.sunElevation : 0;
    const elevFactor =
      elevation <= 0
        ? 0
        : clamp(elevation / AMBIENT_MODEL_WEIGHTS.fallbackMaxElevationDeg, 0, 1) *
          AMBIENT_MODEL_WEIGHTS.fallbackMaxScore;
    const windowWeightSum =
      AMBIENT_MODEL_WEIGHTS.southWindow + AMBIENT_MODEL_WEIGHTS.westWindow;
    const opennessFactor =
      (openSouth * AMBIENT_MODEL_WEIGHTS.southWindow +
        openWest * AMBIENT_MODEL_WEIGHTS.westWindow) /
      windowWeightSum;
    daylightRaw = clamp(elevFactor * opennessFactor, 0, 1);
    effectiveLux = 0;
  }

  const ceilingDevice = byId.get('ceiling-light');
  const deskDevice = byId.get('desk-light');
  const ledsDevice = byId.get('room-leds');

  const ceilingScore = ceilingDevice?.state?.on ? AMBIENT_MODEL_WEIGHTS.ceilingLight : 0;
  const deskBrightness = clamp(
    typeof deskDevice?.state?.brightness === 'number' ? deskDevice.state.brightness : 100,
    0,
    100
  );
  const deskScore = deskDevice?.state?.on
    ? AMBIENT_MODEL_WEIGHTS.deskLight * (deskBrightness / 100)
    : 0;

  const ledsBrightness = clamp(
    typeof ledsDevice?.state?.brightness === 'number' ? ledsDevice.state.brightness : 100,
    0,
    100
  );
  const ledsScore = ledsDevice?.state?.on
    ? AMBIENT_MODEL_WEIGHTS.roomLeds * (ledsBrightness / 100)
    : 0;

  const lightScores = [ceilingScore, deskScore, ledsScore].sort((a, b) => b - a);
  const artificialRaw = clamp(
    lightScores[0] + AMBIENT_MODEL_WEIGHTS.secondLightBlend * lightScores[1],
    0,
    1
  );

  const combinedRaw = clamp(
    Math.max(daylightRaw, artificialRaw) +
      AMBIENT_MODEL_WEIGHTS.crossSourceBlend * Math.min(daylightRaw, artificialRaw),
    0,
    1
  );

  const minBrightness = Math.round(clamp(config.minBrightness, 0, 100));
  const maxBrightness = Math.round(clamp(config.maxBrightness, minBrightness, 100));
  const manualBrightness = Math.round(clamp(config.manualBrightness, 0, 100));

  const mode: AmbientBrightnessMode = config.autoBrightnessEnabled ? 'auto' : 'manual';
  const targetBrightness =
    mode === 'auto'
      ? Math.round(minBrightness + combinedRaw * (maxBrightness - minBrightness))
      : manualBrightness;

  return {
    targetBrightness: Math.round(clamp(targetBrightness, 0, 100)),
    ambient: {
      mode,
      score: roundScore(combinedRaw),
      daylightScore: roundScore(daylightRaw),
      artificialScore: roundScore(artificialRaw),
      effectiveLux: Math.round(effectiveLux * 10) / 10,
      knxSource,
    },
  };
}
