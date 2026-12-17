import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KNXClientEvents, dptlib } from 'knxultimate';
import { closeDb } from '../src/db/sqlite.js';
import {
  decodeBlindPositionPercent,
  globalKnxService,
  KnxService,
  resolveKnxLocalIp,
} from '../src/services/knx-service.js';
import { getWeatherStatus } from '../src/repo/weather-repo.js';
import { getPlacesStatus } from '../src/repo/places-repo.js';
import { getCarRoutingStatus } from '../src/repo/car-router.js';
import devRouter from '../src/routers/dev.js';
import settingsRouter from '../src/routers/settings.js';
import { requireAuth } from '../src/middleware/auth.js';
import { DevLogBuffer, globalDevLogBuffer } from '../src/services/dev-log-buffer.js';
import { TofTelemetryService, globalTofService } from '../src/services/tof-service.js';
import {
  DEFAULT_PRESENCE_CONFIG,
  getKioskPresenceConfig,
  getLocalDayAndTime,
  isAnyRoutineActive,
  isRoutineWindowActive,
  sanitizePresenceConfig,
} from '../src/services/presence-config.js';
import { getDb } from '../src/db/sqlite.js';
import { createRoutine } from '../src/repo/routines-repo.js';
import {
  computeAmbientBrightness,
  computeBlindOpenness,
} from '../src/services/ambient-brightness.js';
import {
  DeviceService,
  DeviceValidationError,
  globalDeviceService,
} from '../src/services/device-service.js';
import {
  getKnxDeviceWithState,
  resolveGroupAddress,
  updateBlindState,
  updateKnxEnvironmentState,
  updateLightState,
} from '../src/repo/knx-repo.js';
import type { SmartDeviceDTO } from '../src/repo/device-repo.js';

test('KnxService provides connection status and events', () => {
  const status = globalKnxService.getConnectionStatus();
  assert.equal(typeof status.enabled, 'boolean');
  assert.equal(typeof status.connected, 'boolean');
  assert.equal(status.protocol, 'Multicast');
  assert.equal(status.multicastIp, '224.0.23.12');
  assert.equal(status.port, 3671);
  assert.equal(status.physAddr, '1.2.6');
});

test('resolveKnxLocalIp prefers physical wlp/enp interfaces over Docker bridges', () => {
  const ip = resolveKnxLocalIp(undefined, {
    'br-76709835784f': [
      {
        address: '172.18.0.1',
        netmask: '255.255.0.0',
        family: 'IPv4',
        mac: 'aa:67:4b:d1:7c:8b',
        internal: false,
        cidr: '172.18.0.1/16',
      },
    ],
    wlp0s20f3: [
      {
        address: '192.168.20.138',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '2c:33:58:3e:46:94',
        internal: false,
        cidr: '192.168.20.138/24',
      },
    ],
  });
  assert.equal(ip, '192.168.20.138');
});

test('KnxService rebinds multicast socket and retries write after ENETUNREACH / IP change', async () => {
  let currentIp = '192.168.1.158';
  const createdOptions: Array<Record<string, unknown>> = [];
  const writes: Array<{ localIp: unknown; ga: string; value: unknown }> = [];

  const service = new KnxService({
    networkCheckIntervalMs: 0,
    resolveLocalIp: () => currentIp,
    createClient: (options) => {
      createdOptions.push(options);
      const emitter = new EventEmitter() as any;
      emitter._options = options;
      emitter.Connect = () => {
        emitter.emit(KNXClientEvents.connected);
      };
      emitter.Disconnect = async () => {};
      emitter.read = async () => {};
      emitter.write = async (ga: string, value: unknown) => {
        if (options.localIPAddress === '192.168.1.158') {
          const err = Object.assign(
            new Error('send ENETUNREACH 224.0.23.12:3671'),
            { code: 'ENETUNREACH' }
          );
          emitter.emit(KNXClientEvents.error, err);
          throw new Error('The telegram could not be sent');
        }
        writes.push({ localIp: options.localIPAddress, ga, value });
      };
      return emitter;
    },
  });

  service.start();
  assert.equal(service.getConnectionStatus().localIp, '192.168.1.158');

  // Simulate Wi-Fi switch to new subnet before/during command
  currentIp = '192.168.20.138';
  const updated = await service.controlLight('ceiling-light', { on: true });
  assert.equal(updated.state.on, true);
  assert.equal(service.getConnectionStatus().localIp, '192.168.20.138');
  assert.equal(createdOptions.length, 2);
  assert.equal(createdOptions[0].localIPAddress, '192.168.1.158');
  assert.equal(createdOptions[1].localIPAddress, '192.168.20.138');
  assert.equal(writes.length, 1); // switchGA (0/0/29) on ceiling-light
  assert.equal(writes[0].localIp, '192.168.20.138');

  // Simulate Wi-Fi roam on same IP where first write throws ENETUNREACH
  let failOnce = true;
  const origWrite = createdOptions.length;
  const currentClient = (service as any).client;
  const validWrite = currentClient.write;
  currentClient.write = async (ga: string, value: unknown) => {
    if (failOnce) {
      failOnce = false;
      const err = Object.assign(
        new Error('send ENETUNREACH 224.0.23.12:3671'),
        { code: 'ENETUNREACH' }
      );
      currentClient.emit(KNXClientEvents.error, err);
      throw new Error('The telegram could not be sent');
    }
    return validWrite(ga, value);
  };

  await service.controlLight('ceiling-light', { on: false });
  assert.equal(createdOptions.length, origWrite + 1);

  await service.stop();
});

test('getWeatherStatus returns cached/in-memory status without outbound requests', () => {
  const weather = getWeatherStatus();
  assert.equal(weather.provider, 'Open-Meteo');
  assert.equal(typeof weather.cachedEntries, 'number');
  assert.ok(['ok', 'error'].includes(weather.status));
});

test('getPlacesStatus returns configuration and in-memory status', () => {
  const places = getPlacesStatus();
  assert.equal(places.provider, 'Google Maps / Places');
  assert.equal(typeof places.keyConfigured, 'boolean');
  assert.equal(typeof places.cachedEntries, 'number');
  assert.ok(['ok', 'missing_key', 'error'].includes(places.status));
});

test('getCarRoutingStatus returns provider and cache status', () => {
  const car = getCarRoutingStatus();
  assert.ok(car.provider === 'Google Directions' || car.provider === 'OSRM');
  assert.equal(typeof car.keyConfigured, 'boolean');
  assert.equal(typeof car.cachedEntries, 'number');
  assert.ok(['ok', 'degraded', 'error'].includes(car.status));
});

test('devRouter endpoints are defined with requireAuth', () => {
  assert.ok(devRouter);
  const routes = devRouter.stack.map((layer: any) => layer.route?.path).filter(Boolean);
  assert.ok(routes.includes('/api/dev/status'), 'Route /api/dev/status should exist');
  assert.ok(routes.includes('/api/dev/logs'), 'Route /api/dev/logs should exist');
  assert.ok(routes.includes('/api/dev/logs/stream'), 'Route /api/dev/logs/stream should exist');
  assert.ok(routes.includes('/api/dev/tof'), 'Route /api/dev/tof should exist');
  assert.ok(routes.includes('/api/dev/tof/stream'), 'Route /api/dev/tof/stream should exist');
  assert.ok(routes.includes('/api/dev/tof/display'), 'Route /api/dev/tof/display should exist');

  for (const path of [
    '/api/dev/status',
    '/api/dev/logs',
    '/api/dev/logs/stream',
    '/api/dev/tof/stream',
    '/api/dev/tof/display',
  ]) {
    const layer = devRouter.stack.find((l: any) => l.route?.path === path);
    assert.ok(layer, `Layer for ${path} should exist`);
    assert.equal(layer.route.stack[0].handle, requireAuth, `${path} should use requireAuth`);
  }
});

test('DevLogBuffer enforces bounded ring capacity, sequential IDs, and safe circular formatting', () => {
  const buf = new DevLogBuffer(4, 120);

  const circular: Record<string, unknown> = { tag: 'knx' };
  circular.self = circular;

  const e1 = buf.append('info', ['boot', 1]);
  const e2 = buf.append('warn', ['circular:', circular]);
  const e3 = buf.append('error', [new Error('boom')]);
  const e4 = buf.append('info', ['x'.repeat(200)]);
  const e5 = buf.append('info', ['latest']);

  assert.equal(e1.id, 1);
  assert.equal(e5.id, 5);
  assert.equal(buf.getLatestId(), 5);
  assert.ok(!Number.isNaN(Date.parse(e1.timestamp)));
  assert.equal(e2.level, 'warn');
  assert.ok(e2.message.includes('Circular'));
  assert.equal(e3.level, 'error');
  assert.ok(e3.message.includes('boom'));
  assert.equal(e4.message.length, 120);
  assert.ok(e4.message.endsWith('…'));

  const all = buf.getEntries({ limit: 10 });
  assert.equal(all.latestId, 5);
  assert.deepEqual(
    all.entries.map((e) => e.id),
    [2, 3, 4, 5]
  );

  const since3 = buf.getEntries({ since: 3, limit: 10 });
  assert.deepEqual(
    since3.entries.map((e) => e.id),
    [4, 5]
  );

  const limited = buf.getEntries({ limit: 2 });
  assert.deepEqual(
    limited.entries.map((e) => e.id),
    [4, 5]
  );
});

test('DevLogBuffer console capture forwards untouched and restores cleanly', () => {
  const buf = new DevLogBuffer(20);
  const forwarded: Array<{ kind: string; args: unknown[] }> = [];
  const fakeConsole = {
    log: (...args: unknown[]) => forwarded.push({ kind: 'log', args }),
    warn: (...args: unknown[]) => forwarded.push({ kind: 'warn', args }),
    error: (...args: unknown[]) => forwarded.push({ kind: 'error', args }),
  };

  const uninstall = buf.installConsoleCapture(fakeConsole);
  fakeConsole.log('hello', 42);
  fakeConsole.warn('careful');
  fakeConsole.error('failed');

  assert.equal(forwarded.length, 3);
  assert.deepEqual(forwarded[0], { kind: 'log', args: ['hello', 42] });

  const captured = buf.getEntries();
  assert.equal(captured.entries.length, 3);
  assert.equal(captured.entries[0].level, 'info');
  assert.equal(captured.entries[0].message, 'hello 42');
  assert.equal(captured.entries[1].level, 'warn');
  assert.equal(captured.entries[2].level, 'error');

  uninstall();
  fakeConsole.log('after-uninstall');
  assert.equal(forwarded.length, 4);
  assert.equal(buf.getEntries().entries.length, 3);
});

test('GET /api/dev/logs returns filtered entries and respects since/limit', () => {
  globalDevLogBuffer.clear(true);
  globalDevLogBuffer.append('info', ['first']);
  globalDevLogBuffer.append('warn', ['second']);
  globalDevLogBuffer.append('error', ['third']);

  const layer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/logs');
  assert.ok(layer);
  const handler = layer.route.stack[1].handle;

  // Unauthenticated guard inside handler
  let statusCode = 200;
  let payload: any = null;
  const mockResUnauth: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      payload = data;
      return this;
    },
  };
  handler({ query: {} }, mockResUnauth);
  assert.equal(statusCode, 401);

  // Authenticated with since & limit
  statusCode = 200;
  payload = null;
  const mockResAuth: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      payload = data;
      return this;
    },
  };
  handler(
    { user: { id: 'u1', email: 'a@b.c', name: 'A' }, query: { since: '1', limit: '1' } },
    mockResAuth
  );
  assert.equal(statusCode, 200);
  assert.equal(payload.latestId, 3);
  assert.equal(payload.entries.length, 1);
  assert.equal(payload.entries[0].id, 3);
  assert.equal(payload.entries[0].level, 'error');
  assert.equal(payload.entries[0].message, 'third');
});

test('GET /api/dev/logs/stream sets SSE headers, streams backlog + live entries, and cleans up on close', () => {
  globalDevLogBuffer.clear(true);
  globalDevLogBuffer.append('info', ['backlog-line']);

  const layer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/logs/stream');
  assert.ok(layer);
  const handler = layer.route.stack[1].handle;

  const baseListenerCount = globalDevLogBuffer.listenerCount('entry');
  const headers: Record<string, string> = {};
  const chunks: string[] = [];

  const mockReq: any = Object.assign(new EventEmitter(), {
    user: { id: 'u1', email: 'a@b.c', name: 'A' },
    query: { limit: '50' },
    headers: {},
  });

  const mockRes: any = {
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    status() {
      return this;
    },
    json() {
      return this;
    },
  };

  handler(mockReq, mockRes);

  assert.equal(headers['content-type'], 'text/event-stream');
  assert.equal(headers['cache-control'], 'no-cache');
  assert.equal(headers['x-accel-buffering'], 'no');
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].includes('event: log-backlog'));
  assert.ok(chunks[0].includes('backlog-line'));
  assert.equal(globalDevLogBuffer.listenerCount('entry'), baseListenerCount + 1);

  globalDevLogBuffer.append('warn', ['live-line']);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[1].includes('event: log-entry'));
  assert.ok(chunks[1].includes('live-line'));

  mockReq.emit('close');
  assert.equal(globalDevLogBuffer.listenerCount('entry'), baseListenerCount);

  globalDevLogBuffer.append('error', ['after-close']);
  assert.equal(chunks.length, 2);
});

test('TofTelemetryService tracks snapshots, staleness, watcher counts, and monotonic command IDs', () => {
  const service = new TofTelemetryService(2000);

  const bootSnap = service.getSnapshot(1000);
  assert.equal(bootSnap.connected, false);
  assert.equal(bootSnap.distanceCm, null);
  assert.equal(bootSnap.displayOn, null);
  assert.equal(bootSnap.updatedAt, null);
  assert.equal(bootSnap.watchers, 0);
  assert.deepEqual(bootSnap.command, { id: 0, mode: 'auto', displayOn: null });
  assert.equal(bootSnap.mode, null);
  assert.equal(bootSnap.state, null);
  assert.equal(bootSnap.graceRemainingS, null);
  assert.equal(bootSnap.routineActive, false);
  assert.deepEqual(bootSnap.config, DEFAULT_PRESENCE_CONFIG);

  assert.equal(service.incrementWatchers(), 1);
  assert.equal(service.incrementWatchers(), 2);
  assert.equal(service.decrementWatchers(), 1);
  assert.equal(service.decrementWatchers(), 0);
  assert.equal(service.decrementWatchers(), 0);

  const emitted: any[] = [];
  service.on('state', (s) => emitted.push(s));

  const rec = service.recordTelemetry(
    { distanceCm: 74.3, displayOn: true, sensorTimestamp: '2026-01-01T00:00:00.000Z' },
    5000
  );
  assert.equal(rec.connected, true);
  assert.equal(rec.distanceCm, 74.3);
  assert.equal(rec.displayOn, true);
  assert.equal(rec.sensorTimestamp, '2026-01-01T00:00:00.000Z');
  assert.equal(emitted.length, 1);

  assert.equal(service.getSnapshot(6999).connected, true);
  assert.equal(service.getSnapshot(7001).connected, false);

  const cmd1 = service.setDisplayCommand(false, 5100);
  assert.deepEqual(cmd1, { id: 1, mode: 'manual', displayOn: false });
  const cmd2 = service.setDisplayCommand(true, 5200);
  assert.deepEqual(cmd2, { id: 2, mode: 'manual', displayOn: true });
  const cmd3 = service.setAutoModeCommand(5300);
  assert.deepEqual(cmd3, { id: 3, mode: 'auto', displayOn: null });
  assert.equal(emitted.length, 4);
  assert.deepEqual(emitted[2].command, { id: 2, mode: 'manual', displayOn: true });
  assert.deepEqual(emitted[3].command, { id: 3, mode: 'auto', displayOn: null });
});

test('POST /api/dev/tof enforces token auth (503/401), validates payload (400), and returns watchers + command', () => {
  globalTofService.reset();
  const layer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/tof');
  assert.ok(layer);
  const handler = layer.route.stack[0].handle;

  const invoke = (req: any) => {
    let statusCode = 200;
    let payload: any = null;
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        payload = data;
        return this;
      },
    };
    handler(req, res);
    return { statusCode, payload };
  };

  const prevToken = process.env.TOF_AGENT_TOKEN;
  try {
    delete process.env.TOF_AGENT_TOKEN;
    const unconfigured = invoke({
      headers: { 'x-tof-token': 'secret-123' },
      body: { distanceCm: 80.5, displayOn: true },
    });
    assert.equal(unconfigured.statusCode, 503);

    process.env.TOF_AGENT_TOKEN = 'secret-token-abc';
    const missing = invoke({
      headers: {},
      body: { distanceCm: 80.5, displayOn: true },
    });
    assert.equal(missing.statusCode, 401);

    const wrong = invoke({
      headers: { 'x-tof-token': 'wrong-token-xyz' },
      body: { distanceCm: 80.5, displayOn: true },
    });
    assert.equal(wrong.statusCode, 401);

    const valid = invoke({
      headers: { 'x-tof-token': 'secret-token-abc' },
      body: {
        distanceCm: 74.3,
        displayOn: true,
        mode: 'auto',
        state: 'ACTIVE',
        graceRemainingS: null,
        appliedConfigVersion: 0,
        currentBrightness: 38,
      },
    });
    assert.equal(valid.statusCode, 200);
    assert.equal(valid.payload.ok, true);
    assert.equal(valid.payload.watchers, 0);
    assert.deepEqual(valid.payload.command, { id: 0, mode: 'auto', displayOn: null });
    assert.equal(typeof valid.payload.routineActive, 'boolean');
    assert.ok(valid.payload.config && typeof valid.payload.config.activeDistanceCm === 'number');
    assert.equal(typeof valid.payload.targetBrightness, 'number');
    assert.ok(valid.payload.ambient && typeof valid.payload.ambient.daylightScore === 'number');
    assert.equal(globalTofService.getSnapshot().distanceCm, 74.3);
    assert.equal(globalTofService.getSnapshot().mode, 'auto');
    assert.equal(globalTofService.getSnapshot().state, 'ACTIVE');
    assert.equal(globalTofService.getSnapshot().appliedConfigVersion, 0);
    assert.equal(globalTofService.getSnapshot().currentBrightness, 38);

    const badBrightness = invoke({
      headers: { 'x-tof-token': 'secret-token-abc' },
      body: { distanceCm: 50, displayOn: true, currentBrightness: 150 },
    });
    assert.equal(badBrightness.statusCode, 400);

    const badDisplay = invoke({
      headers: { 'x-tof-token': 'secret-token-abc' },
      body: { distanceCm: 50, displayOn: 'yes' },
    });
    assert.equal(badDisplay.statusCode, 400);

    const badDistance = invoke({
      headers: { 'x-tof-token': 'secret-token-abc' },
      body: { distanceCm: 'far', displayOn: true },
    });
    assert.equal(badDistance.statusCode, 400);
    // Previous valid sample untouched
    assert.equal(globalTofService.getSnapshot().distanceCm, 74.3);

    const nullDistance = invoke({
      headers: { 'x-tof-token': 'secret-token-abc' },
      body: { distanceCm: null, displayOn: false },
    });
    assert.equal(nullDistance.statusCode, 200);
    assert.equal(globalTofService.getSnapshot().distanceCm, null);
    assert.equal(globalTofService.getSnapshot().displayOn, false);
  } finally {
    if (prevToken === undefined) {
      delete process.env.TOF_AGENT_TOKEN;
    } else {
      process.env.TOF_AGENT_TOKEN = prevToken;
    }
  }
});

test('GET /api/dev/tof/stream and POST /api/dev/tof/display stream tof-state and track watchers cleanly', () => {
  globalTofService.reset();
  const streamLayer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/tof/stream');
  const displayLayer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/tof/display');
  assert.ok(streamLayer);
  assert.ok(displayLayer);

  const streamHandler = streamLayer.route.stack[1].handle;
  const displayHandler = displayLayer.route.stack[1].handle;

  const headers: Record<string, string> = {};
  const chunks: string[] = [];

  const mockReq: any = Object.assign(new EventEmitter(), {
    user: { id: 'u1', email: 'a@b.c', name: 'A' },
    headers: {},
  });
  const mockRes: any = {
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    status() {
      return this;
    },
    json() {
      return this;
    },
  };

  streamHandler(mockReq, mockRes);

  assert.equal(headers['content-type'], 'text/event-stream');
  assert.equal(headers['cache-control'], 'no-cache');
  assert.equal(headers['x-accel-buffering'], 'no');
  assert.equal(globalTofService.getWatcherCount(), 1);
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].includes('event: tof-state'));

  // Invalid display payload -> 400 without incrementing command id
  let statusCode = 200;
  let payload: any = null;
  const makeJsonRes = () => ({
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      payload = data;
      return this;
    },
  });

  displayHandler({ user: { id: 'u1' }, body: { on: 'false' } }, makeJsonRes());
  assert.equal(statusCode, 400);
  assert.equal(globalTofService.getCommand().id, 0);

  // Valid display OFF command -> increments command id & emits SSE event
  statusCode = 200;
  payload = null;
  displayHandler({ user: { id: 'u1' }, body: { on: false } }, makeJsonRes());
  assert.equal(statusCode, 200);
  assert.deepEqual(payload, { ok: true, command: { id: 1, mode: 'manual', displayOn: false } });
  assert.equal(chunks.length, 2);
  assert.ok(chunks[1].includes('"id":1'));
  assert.ok(chunks[1].includes('"mode":"manual"'));
  assert.ok(chunks[1].includes('"displayOn":false'));

  // Valid AUTO resume command -> increments command id & emits SSE event
  statusCode = 200;
  payload = null;
  displayHandler({ user: { id: 'u1' }, body: { mode: 'auto' } }, makeJsonRes());
  assert.equal(statusCode, 200);
  assert.deepEqual(payload, { ok: true, command: { id: 2, mode: 'auto', displayOn: null } });
  assert.equal(chunks.length, 3);
  assert.ok(chunks[2].includes('"id":2'));
  assert.ok(chunks[2].includes('"mode":"auto"'));

  // Telemetry update emits SSE event
  globalTofService.recordTelemetry({ distanceCm: 112.4, displayOn: false, mode: 'auto', state: 'GRACE', graceRemainingS: 32 });
  assert.equal(chunks.length, 4);
  assert.ok(chunks[3].includes('"distanceCm":112.4'));
  assert.ok(chunks[3].includes('"state":"GRACE"'));
  assert.ok(chunks[3].includes('"graceRemainingS":32'));

  // Disconnect decrements watcher count and stops receiving events
  mockReq.emit('close');
  assert.equal(globalTofService.getWatcherCount(), 0);
  globalTofService.recordTelemetry({ distanceCm: 99.1, displayOn: true });
  assert.equal(chunks.length, 4);
});

test('GET /api/dev/status includes tof snapshot', () => {
  globalTofService.reset();
  globalTofService.recordTelemetry({ distanceCm: 65.2, displayOn: true });

  const layer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/status');
  assert.ok(layer);
  const handler = layer.route.stack[1].handle;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smarthub-dev-status-'));
  const prevDbPath = process.env.DB_PATH;
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  closeDb();

  try {
    let statusCode = 200;
    let payload: any = null;
    const mockRes: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        payload = data;
        return this;
      },
    };

    handler({ user: { id: 'u1', email: 'a@b.c', name: 'A' } }, mockRes);
    assert.equal(statusCode, 200);
    assert.ok(payload.tof);
    assert.equal(payload.tof.connected, true);
    assert.equal(payload.tof.distanceCm, 65.2);
    assert.equal(payload.tof.displayOn, true);
    assert.ok(typeof payload.tof.updatedAt === 'string');
  } finally {
    closeDb();
    if (prevDbPath === undefined) {
      delete process.env.DB_PATH;
    } else {
      process.env.DB_PATH = prevDbPath;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizePresenceConfig returns defaults and clamps out-of-range values safely', () => {
  const defaults = sanitizePresenceConfig(undefined);
  assert.deepEqual(defaults, DEFAULT_PRESENCE_CONFIG);

  const clamped = sanitizePresenceConfig({
    enabled: false,
    activeDistanceCm: 10,
    preWakeDistanceCm: 15,
    preWakeAbortMs: 9999,
    graceSeconds: 1,
    cooldownSeconds: 1,
    routineWakeEnabled: false,
    roiWidth: 2,
    roiHeight: 99,
    roiOffsetX: -20,
    roiOffsetY: 12,
  });

  assert.equal(clamped.enabled, false);
  assert.equal(clamped.activeDistanceCm, 30);
  assert.equal(clamped.preWakeDistanceCm, 30); // clamped >= activeDistanceCm
  assert.equal(clamped.preWakeAbortMs, 2500);
  assert.equal(clamped.graceSeconds, 5);
  assert.equal(clamped.cooldownSeconds, 3); // hardware safety floor
  assert.equal(clamped.routineWakeEnabled, false);
  assert.equal(clamped.roiWidth, 4);
  assert.equal(clamped.roiHeight, 16);
  assert.equal(clamped.roiOffsetX, -6);
  assert.equal(clamped.roiOffsetY, 6);

  // preWakeDistanceCm must be >= activeDistanceCm even when activeDistanceCm is high
  const invertedZones = sanitizePresenceConfig({
    activeDistanceCm: 280,
    preWakeDistanceCm: 150,
  });
  assert.equal(invertedZones.activeDistanceCm, 280);
  assert.equal(invertedZones.preWakeDistanceCm, 280);

  // Wake-fade and brightness clamping
  const clampedBrightness = sanitizePresenceConfig({
    wakeFadeEnabled: false,
    wakeFadeDurationMs: 9999,
    autoBrightnessEnabled: false,
    minBrightness: 95,
    maxBrightness: 50,
    manualBrightness: -20,
  });
  assert.equal(clampedBrightness.wakeFadeEnabled, false);
  assert.equal(clampedBrightness.wakeFadeDurationMs, 2500);
  assert.equal(clampedBrightness.autoBrightnessEnabled, false);
  assert.equal(clampedBrightness.minBrightness, 80);
  assert.equal(clampedBrightness.maxBrightness, 80); // clamped >= minBrightness
  assert.equal(clampedBrightness.manualBrightness, 0);

  const highManual = sanitizePresenceConfig({
    wakeFadeDurationMs: -10,
    manualBrightness: 150,
  });
  assert.equal(highManual.wakeFadeDurationMs, 0);
  assert.equal(highManual.manualBrightness, 100);
});

test('isRoutineWindowActive and isAnyRoutineActive evaluate Europe/Berlin normal and overnight windows', () => {
  // 2026-07-06 is Monday in Europe/Berlin (CEST = UTC+2)
  // 05:30 UTC -> 07:30 Europe/Berlin (Mon = 1)
  const mondayMorningBerlin = new Date('2026-07-06T05:30:00Z');
  const localMorning = getLocalDayAndTime(mondayMorningBerlin, 'Europe/Berlin');
  assert.equal(localMorning.dayOfWeek, 1);
  assert.equal(localMorning.timeHHMM, '07:30');

  assert.equal(
    isRoutineWindowActive({ startTime: '07:00', endTime: '08:30', days: [1, 2, 3] }, 1, '07:30'),
    true
  );
  assert.equal(
    isRoutineWindowActive({ startTime: '07:00', endTime: '08:30', days: [2, 3] }, 1, '07:30'),
    false
  );
  assert.equal(
    isRoutineWindowActive({ startTime: '22:30', endTime: '06:30', days: [1] }, 1, '01:15'),
    true
  );
  assert.equal(
    isRoutineWindowActive({ startTime: '22:30', endTime: '06:30', days: [1] }, 1, '12:00'),
    false
  );

  // SQLite end-to-end routine evaluation + settings persistence
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smarthub-presence-cfg-'));
  const prevDbPath = process.env.DB_PATH;
  const prevKioskUser = process.env.KIOSK_USER_ID;
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  delete process.env.KIOSK_USER_ID;
  closeDb();

  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, email, name, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('kiosk-1', 'kiosk@example.com', 'Kiosk', 'hash', nowIso, nowIso);

    // Before saving settings, kiosk config returns defaults
    assert.deepEqual(getKioskPresenceConfig(), DEFAULT_PRESENCE_CONFIG);
    assert.equal(isAnyRoutineActive({ now: mondayMorningBerlin, timeZone: 'Europe/Berlin' }), false);

    // Add weekday morning routine + overnight routine
    createRoutine({
      userId: 'kiosk-1',
      name: 'Morning Commute',
      startTime: '07:00',
      endTime: '08:30',
      days: [1],
      config: {},
    });
    createRoutine({
      userId: 'kiosk-1',
      name: 'Night Shift',
      startTime: '22:30',
      endTime: '06:30',
      days: [2],
      config: {},
    });

    // Monday 07:30 Europe/Berlin -> active
    assert.equal(isAnyRoutineActive({ now: mondayMorningBerlin, timeZone: 'Europe/Berlin' }), true);
    // Monday 12:00 Europe/Berlin (10:00 UTC) -> inactive
    assert.equal(
      isAnyRoutineActive({ now: new Date('2026-07-06T10:00:00Z'), timeZone: 'Europe/Berlin' }),
      false
    );
    // Tuesday 01:15 Europe/Berlin (Monday 23:15 UTC) -> overnight active on Tuesday (day 2)
    assert.equal(
      isAnyRoutineActive({ now: new Date('2026-07-06T23:15:00Z'), timeZone: 'Europe/Berlin' }),
      true
    );

    // Verify GET /api/settings and PUT /api/settings sanitize presence and bump version
    const getLayer = settingsRouter.stack.find(
      (l: any) => l.route?.path === '/api/settings' && l.route?.methods?.get
    );
    const putLayer = settingsRouter.stack.find(
      (l: any) => l.route?.path === '/api/settings' && l.route?.methods?.put
    );
    assert.ok(getLayer && putLayer);

    const callRoute = (handler: any, body?: any) => {
      let status = 200;
      let data: any = null;
      handler(
        { user: { id: 'kiosk-1', email: 'kiosk@example.com', name: 'Kiosk' }, body },
        {
          status(code: number) {
            status = code;
            return this;
          },
          json(payload: any) {
            data = payload;
            return this;
          },
        }
      );
      return { status, data };
    };

    const initialGet = callRoute(getLayer.route.stack[1].handle);
    assert.equal(initialGet.status, 200);
    assert.deepEqual(initialGet.data.presence, DEFAULT_PRESENCE_CONFIG);

    const putRes = callRoute(putLayer.route.stack[1].handle, {
      clockType: 'analog',
      presence: {
        activeDistanceCm: 180,
        preWakeDistanceCm: 100, // should clamp up to 180
        cooldownSeconds: 1, // should clamp up to 3
        roiWidth: 12,
        roiOffsetX: 3,
      },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.clockType, 'analog');
    assert.equal(putRes.data.presence.activeDistanceCm, 180);
    assert.equal(putRes.data.presence.preWakeDistanceCm, 180);
    assert.equal(putRes.data.presence.cooldownSeconds, 3);
    assert.equal(putRes.data.presence.roiWidth, 12);
    assert.equal(putRes.data.presence.roiOffsetX, 3);
    assert.ok(putRes.data.presence.version > 0);

    // Kiosk reader reflects saved settings from SQLite
    const persisted = getKioskPresenceConfig();
    assert.equal(persisted.activeDistanceCm, 180);
    assert.equal(persisted.roiWidth, 12);
    assert.equal(persisted.version, putRes.data.presence.version);

    // Saving non-presence setting preserves presence config intact
    const putClockOnly = callRoute(putLayer.route.stack[1].handle, { clockType: 'digital' });
    assert.equal(putClockOnly.data.clockType, 'digital');
    assert.equal(putClockOnly.data.presence.activeDistanceCm, 180);
    assert.equal(putClockOnly.data.presence.version, putRes.data.presence.version);
  } finally {
    closeDb();
    if (prevDbPath === undefined) {
      delete process.env.DB_PATH;
    } else {
      process.env.DB_PATH = prevDbPath;
    }
    if (prevKioskUser === undefined) {
      delete process.env.KIOSK_USER_ID;
    } else {
      process.env.KIOSK_USER_ID = prevKioskUser;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function makeTestDevices(overrides?: {
  ceilingOn?: boolean;
  deskOn?: boolean;
  deskBrightness?: number;
  ledsOn?: boolean;
  ledsBrightness?: number;
  southHeight?: number | undefined;
  southSlat?: number;
  westHeight?: number | undefined;
  westSlat?: number;
}): SmartDeviceDTO[] {
  const o = overrides ?? {};
  return [
    {
      id: 'ceiling-light',
      name: 'Deckenlicht KZ West',
      room: 'KZ West',
      category: 'light',
      capabilities: ['switch'],
      state: { on: o.ceilingOn ?? false, updatedAt: null },
    },
    {
      id: 'desk-light',
      name: 'Schreibtischlicht Arthur',
      room: 'KZ West',
      category: 'light',
      capabilities: ['switch', 'brightness'],
      state: {
        on: o.deskOn ?? false,
        brightness: o.deskBrightness ?? 100,
        updatedAt: null,
      },
    },
    {
      id: 'room-leds',
      name: 'LED Strip KZ West',
      room: 'KZ West',
      category: 'light',
      capabilities: ['switch', 'brightness', 'rgb'],
      state: {
        on: o.ledsOn ?? false,
        brightness: o.ledsBrightness ?? 100,
        updatedAt: null,
      },
    },
    {
      id: 'blind-south',
      name: 'Jalousie Süd',
      room: 'KZ West',
      category: 'blind',
      capabilities: ['blind_move', 'blind_angle'],
      state: {
        ...(o.southHeight !== undefined ? { heightPos: o.southHeight } : {}),
        slatAngle: o.southSlat ?? 0,
        updatedAt: null,
      },
    },
    {
      id: 'blind-west',
      name: 'Jalousie West',
      room: 'KZ West',
      category: 'blind',
      capabilities: ['blind_move', 'blind_angle'],
      state: {
        ...(o.westHeight !== undefined ? { heightPos: o.westHeight } : {}),
        slatAngle: o.westSlat ?? 0,
        updatedAt: null,
      },
    },
  ];
}

test('computeAmbientBrightness models KZ West night, lights, blinds, KNX fallback, and manual mode', () => {
  const autoCfg = {
    autoBrightnessEnabled: true,
    minBrightness: 8,
    maxBrightness: 92,
    manualBrightness: 45,
  };

  // Blind openness edge cases
  assert.equal(computeBlindOpenness(undefined), 0.5);
  assert.equal(
    computeBlindOpenness(makeTestDevices({ southHeight: 0, southSlat: 100 }).find((d) => d.id === 'blind-south')),
    1
  );
  assert.equal(
    computeBlindOpenness(makeTestDevices({ southHeight: 100, southSlat: 0 }).find((d) => d.id === 'blind-south')),
    0.45
  );
  assert.equal(
    computeBlindOpenness(makeTestDevices({ southHeight: 100, southSlat: 100 }).find((d) => d.id === 'blind-south')),
    0
  );

  // 1. Pitch-black bedroom at night
  const pitchBlack = computeAmbientBrightness(
    { luxSouth: 0, luxWest: 0, sunElevation: -15, source: 'knx' },
    makeTestDevices({ southHeight: 100, southSlat: 100, westHeight: 100, westSlat: 100 }),
    autoCfg
  );
  assert.equal(pitchBlack.targetBrightness, 8);
  assert.equal(pitchBlack.ambient.mode, 'auto');
  assert.equal(pitchBlack.ambient.daylightScore, 0);
  assert.equal(pitchBlack.ambient.artificialScore, 0);
  assert.equal(pitchBlack.ambient.score, 0);
  assert.equal(pitchBlack.ambient.effectiveLux, 0);
  assert.equal(pitchBlack.ambient.knxSource, 'knx');

  // 2. Room lights individually & combined at night
  const ledsOnly = computeAmbientBrightness(
    { luxSouth: 0, luxWest: 0, sunElevation: -10, source: 'knx' },
    makeTestDevices({ ledsOn: true, ledsBrightness: 100 }),
    autoCfg
  );
  assert.equal(ledsOnly.ambient.artificialScore, 0.1);
  assert.equal(ledsOnly.targetBrightness, 16);

  const deskOnly = computeAmbientBrightness(
    { luxSouth: 0, luxWest: 0, sunElevation: -10, source: 'knx' },
    makeTestDevices({ deskOn: true, deskBrightness: 100 }),
    autoCfg
  );
  assert.equal(deskOnly.ambient.artificialScore, 0.55);
  assert.equal(deskOnly.targetBrightness, 54);

  const ceilingOnly = computeAmbientBrightness(
    { luxSouth: 0, luxWest: 0, sunElevation: -10, source: 'knx' },
    makeTestDevices({ ceilingOn: true }),
    autoCfg
  );
  assert.equal(ceilingOnly.ambient.artificialScore, 0.78);
  assert.equal(ceilingOnly.targetBrightness, 74);

  const ceilingAndDesk = computeAmbientBrightness(
    { luxSouth: 0, luxWest: 0, sunElevation: -10, source: 'knx' },
    makeTestDevices({ ceilingOn: true, deskOn: true, deskBrightness: 100 }),
    autoCfg
  );
  assert.equal(ceilingAndDesk.ambient.artificialScore, 0.863);
  assert.equal(ceilingAndDesk.targetBrightness, 80);

  // 3. Bright sunny afternoon: open blinds vs West-only vs closed blinds
  const sunnyOpen = computeAmbientBrightness(
    { luxSouth: 50000, luxWest: 20000, sunElevation: 45, source: 'knx' },
    makeTestDevices({ southHeight: 0, westHeight: 0 }),
    autoCfg
  );
  assert.equal(sunnyOpen.ambient.effectiveLux, 59000);
  assert.equal(sunnyOpen.ambient.daylightScore, 1);
  assert.equal(sunnyOpen.targetBrightness, 92);

  const sunnyWestOnly = computeAmbientBrightness(
    { luxSouth: 50000, luxWest: 20000, sunElevation: 45, source: 'knx' },
    makeTestDevices({ southHeight: 100, southSlat: 100, westHeight: 0 }),
    autoCfg
  );
  assert.equal(sunnyWestOnly.ambient.effectiveLux, 9000);
  assert.equal(sunnyWestOnly.targetBrightness, 79);

  const sunnyClosed = computeAmbientBrightness(
    { luxSouth: 50000, luxWest: 20000, sunElevation: 45, source: 'knx' },
    makeTestDevices({ southHeight: 100, southSlat: 100, westHeight: 100, westSlat: 100 }),
    autoCfg
  );
  assert.equal(sunnyClosed.ambient.effectiveLux, 0);
  assert.equal(sunnyClosed.ambient.daylightScore, 0);
  assert.equal(sunnyClosed.targetBrightness, 8);

  // 4. KNX fallback mode uses sunElevation conservatively weighted by blinds
  const fallbackNight = computeAmbientBrightness(
    { luxSouth: 10, luxWest: 10, sunElevation: -5, source: 'fallback' },
    makeTestDevices({ southHeight: 0, westHeight: 0 }),
    autoCfg
  );
  assert.equal(fallbackNight.ambient.knxSource, 'fallback');
  assert.equal(fallbackNight.ambient.daylightScore, 0);
  assert.equal(fallbackNight.targetBrightness, 8);

  const fallbackDay = computeAmbientBrightness(
    { luxSouth: 50000, luxWest: 20000, sunElevation: 45, source: 'fallback' },
    makeTestDevices({ southHeight: 0, westHeight: 0 }),
    autoCfg
  );
  assert.equal(fallbackDay.ambient.knxSource, 'fallback');
  assert.equal(fallbackDay.ambient.daylightScore, 0.65);
  assert.equal(fallbackDay.targetBrightness, 63);

  // 5. Manual mode ignores KNX lux and room lights
  const manual = computeAmbientBrightness(
    { luxSouth: 50000, luxWest: 20000, sunElevation: 45, source: 'knx' },
    makeTestDevices({ ceilingOn: true, southHeight: 0, westHeight: 0 }),
    { ...autoCfg, autoBrightnessEnabled: false, manualBrightness: 45 }
  );
  assert.equal(manual.ambient.mode, 'manual');
  assert.equal(manual.targetBrightness, 45);
});

test('Live KNX device-state and environment-state events broadcast updated ambient brightness to ToF SSE watchers', () => {
  globalTofService.reset();
  updateLightState('ceiling-light', { on: false });
  updateKnxEnvironmentState({ luxSouth: 0, luxWest: 0, sunElevation: -10 });

  const streamLayer = devRouter.stack.find((l: any) => l.route?.path === '/api/dev/tof/stream');
  assert.ok(streamLayer);
  const streamHandler = streamLayer.route.stack[1].handle;

  const chunks: string[] = [];
  const mockReq: any = Object.assign(new EventEmitter(), {
    user: { id: 'u1', email: 'a@b.c', name: 'A' },
    headers: {},
  });
  const mockRes: any = {
    writableEnded: false,
    setHeader() {},
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    status() {
      return this;
    },
    json() {
      return this;
    },
  };

  streamHandler(mockReq, mockRes);
  assert.equal(chunks.length, 1);

  try {
    // Turning on ceiling-light emits device-state -> updates ambient & streams tof-state
    updateLightState('ceiling-light', { on: true });
    globalDeviceService.emit('device-state', globalDeviceService.getDevice('ceiling-light'));
    assert.equal(chunks.length, 2);
    assert.ok(chunks[1].includes('"artificialScore":0.78'));
    assert.ok(chunks[1].includes('"targetBrightness":74'));

    // Updating KNX environment emits environment-state -> updates daylightScore & streams tof-state
    updateKnxEnvironmentState({ luxSouth: 50000, luxWest: 20000, sunElevation: 40 });
    globalDeviceService.emit('environment-state', globalDeviceService.getEnvironment());
    assert.equal(chunks.length, 3);
    assert.ok(chunks[2].includes('"knxSource":"knx"'));
    assert.ok(chunks[2].includes('"targetBrightness":92'));
  } finally {
    mockReq.emit('close');
    updateLightState('ceiling-light', { on: false });
  }
});

test('decodeBlindPositionPercent decodes 2-byte KNX DPT 9 floats and 1-byte DPT 5.001 without cliff', () => {
  // 0x1CE2 -> exp=3, mant=1250 -> 0.01 * 1250 * 8 = 100%
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([0x1c, 0xe2])), {
    raw: 0x1ce2,
    percent: 100,
  });
  // 0x14E2 -> exp=2, mant=1250 -> 0.01 * 1250 * 4 = 50%
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([0x14, 0xe2])), {
    raw: 0x14e2,
    percent: 50,
  });
  // 0x0000 -> 0%
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([0x00, 0x00])), {
    raw: 0x0000,
    percent: 0,
  });
  // Negative DPT 9 float (-1.00 = 0x879C) clamps to 0%
  assert.equal(decodeBlindPositionPercent(Buffer.from([0x87, 0x9c])).percent, 0);
  // Large DPT 9 float (>100) clamps to 100%
  assert.equal(decodeBlindPositionPercent(Buffer.from([0x24, 0xe2])).percent, 100);

  // 1-byte DPT 5.001: smooth linear scaling with no <= 100 cliff
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([0])), { raw: 0, percent: 0 });
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([100])), { raw: 100, percent: 39 });
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([101])), { raw: 101, percent: 40 });
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([128])), { raw: 128, percent: 50 });
  assert.deepEqual(decodeBlindPositionPercent(Buffer.from([255])), { raw: 255, percent: 100 });
  assert.deepEqual(decodeBlindPositionPercent(Buffer.alloc(0)), { raw: 0, percent: 0 });

  // Verify blind status GAs are registered as DPT 9.001
  for (const ga of ['0/1/64', '0/1/65', '0/1/70', '0/1/71']) {
    const resolved = resolveGroupAddress(ga);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].dpt, '9.001');
  }
});

test('KnxService filters self-originated multicast loopback indications and syncs blinds-all aggregate', async () => {
  let mockClient: any = null;
  const service = new KnxService({
    networkCheckIntervalMs: 0,
    startupReadIntervalMs: 60000,
    physAddr: '1.2.6',
    resolveLocalIp: () => '192.0.2.25',
    createClient: (options) => {
      const emitter = new EventEmitter() as any;
      emitter._options = options;
      emitter.Connect = () => emitter.emit(KNXClientEvents.connected);
      emitter.Disconnect = async () => {};
      emitter.read = async () => {};
      emitter.write = async () => {};
      mockClient = emitter;
      return emitter;
    },
  });

  const emitted: Array<{ id: string; state: any }> = [];
  service.on('knx-state', (dev) => emitted.push({ id: dev.id, state: dev.state }));

  service.start();
  try {
    // 1. Outgoing stepDown sets lastAction = 'stepDown'
    await service.controlBlind('blinds-all', 'stepDown');
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).lastAction, 'stepDown');

    // Self-originated loopback on 0/1/36 from 1.2.6 MUST be ignored (lastAction stays 'stepDown')
    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.2.6' },
          dstAddress: { toString: () => '0/1/36' },
          npdu: { isGroupWrite: true, isGroupResponse: false, dataValue: Buffer.from([1]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).lastAction, 'stepDown');

    // External wall switch indication on 0/1/36 from 1.1.10 IS processed
    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.1.10' },
          dstAddress: { toString: () => '0/1/36' },
          npdu: { isGroupWrite: true, isGroupResponse: false, dataValue: Buffer.from([0]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).lastAction, 'stop');

    // 2. DPT 9 bus updates on blind-west & blind-south recompute blinds-all aggregate & emit SSE
    emitted.length = 0;
    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.2.2' },
          dstAddress: { toString: () => '0/1/70' }, // blind-west posHeight = 100%
          npdu: { isGroupWrite: false, isGroupResponse: true, dataValue: Buffer.from([0x1c, 0xe2]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blind-west')?.state as any).heightPos, 100);
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).heightPos, 100);
    assert.ok(emitted.some((e) => e.id === 'blinds-all' && e.state.heightPos === 100));

    // blind-south posHeight = 50% -> blinds-all heightPos averages to 75%
    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.2.2' },
          dstAddress: { toString: () => '0/1/64' },
          npdu: { isGroupWrite: false, isGroupResponse: true, dataValue: Buffer.from([0x14, 0xe2]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blind-south')?.state as any).heightPos, 50);
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).heightPos, 75);

    // blind-west posSlat = 100%, blind-south posSlat = 0% -> blinds-all slatPos = 50%
    emitted.length = 0;
    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.2.2' },
          dstAddress: { toString: () => '0/1/71' },
          npdu: { isGroupWrite: true, isGroupResponse: false, dataValue: Buffer.from([0x1c, 0xe2]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).slatPos, 100);

    mockClient.emit(
      KNXClientEvents.indication,
      {
        cEMIMessage: {
          srcAddress: { toString: () => '1.2.2' },
          dstAddress: { toString: () => '0/1/65' },
          npdu: { isGroupWrite: true, isGroupResponse: false, dataValue: Buffer.from([0x00, 0x00]) },
        },
      },
      false
    );
    assert.equal((getKnxDeviceWithState('blinds-all')?.state as any).slatPos, 50);
    assert.ok(emitted.some((e) => e.id === 'blinds-all' && e.state.slatPos === 50));
  } finally {
    await service.stop();
    updateBlindState('blind-west', { heightPos: 0, slatPos: 0 });
    updateBlindState('blind-south', { heightPos: 0, slatPos: 0 });
    updateBlindState('blinds-all', { heightPos: 0, slatPos: 0 });
  }
});

test('DeviceService multi-step blindAction and legacy slatAngle (zero-delta no-op, no fake slatPos)', async () => {
  const writes: Array<{ ga: string; value: unknown; dpt: string }> = [];
  const knx = new KnxService({
    networkCheckIntervalMs: 0,
    startupReadIntervalMs: 60000,
    stepDelayMs: 0,
    resolveLocalIp: () => '192.0.2.25',
    createClient: (options) => {
      const emitter = new EventEmitter() as any;
      emitter._options = options;
      emitter.Connect = () => emitter.emit(KNXClientEvents.connected);
      emitter.Disconnect = async () => {};
      emitter.read = async () => {};
      emitter.write = async (ga: string, value: unknown, dpt: string) => {
        writes.push({ ga, value, dpt });
      };
      return emitter;
    },
  });

  const devService = new DeviceService(knx);
  knx.start();
  try {
    // Seed real bus slat position 50% on both blinds -> blinds-all slatPos = 50%
    updateBlindState('blind-west', { slatPos: 50, rawSlatPos: 0x14e2 });
    updateBlindState('blind-south', { slatPos: 50, rawSlatPos: 0x14e2 });
    updateBlindState('blinds-all', { slatPos: 50 });

    // 1. Explicit multi-step stepDown (steps: 3) -> 3 pulses of 1 on 0/1/36 (DPT 1.007)
    writes.length = 0;
    await devService.executeCommand('blinds-all', { blindAction: 'stepDown', steps: 3 });
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[0], { ga: '0/1/36', value: 1, dpt: '1.007' });
    assert.equal(devService.getDevice('blinds-all')?.state.slatAngle, 50);

    // 2. Steps > 10 clamps to 10 pulses
    writes.length = 0;
    await devService.executeCommand('blinds-all', { blindAction: 'stepUp', steps: 15 });
    assert.equal(writes.length, 10);
    assert.deepEqual(writes[0], { ga: '0/1/36', value: 0, dpt: '1.007' });

    // 3. Invalid steps (0 or non-integer) throws DeviceValidationError
    assert.throws(
      () => devService.validateCommand('blinds-all', { blindAction: 'stepUp', steps: 0 }),
      DeviceValidationError
    );
    assert.throws(
      () => devService.validateCommand('blinds-all', { blindAction: 'stepUp', steps: 1.5 }),
      DeviceValidationError
    );

    // 4. Zero-delta slatAngle is a strict no-op (0 telegrams); non-zero delta sends calibrated direct step pulses (~10.5%/step)
    writes.length = 0;
    const unchanged = await devService.executeCommand('blinds-all', { slatAngle: 50 });
    assert.equal(writes.length, 0);
    assert.equal(unchanged.state.slatAngle, 50);

    // +20 delta -> round(20/10.5) = 2 stepDown pulses, does NOT fabricate fake slatPos
    writes.length = 0;
    await devService.executeCommand('blinds-all', { slatAngle: 70 });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], { ga: '0/1/36', value: 1, dpt: '1.007' });
    assert.equal(devService.getDevice('blinds-all')?.state.slatAngle, 50);
    assert.equal(devService.getDevice('blind-west')?.state.slatAngle, 50);
    assert.equal(devService.getDevice('blind-south')?.state.slatAngle, 50);

    // -15 delta -> round(15/10.5) = 1 stepUp pulse, does NOT fabricate fake slatPos
    writes.length = 0;
    await devService.executeCommand('blinds-all', { slatAngle: 35 });
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0], { ga: '0/1/36', value: 0, dpt: '1.007' });
    assert.equal(devService.getDevice('blinds-all')?.state.slatAngle, 50);
  } finally {
    await knx.stop();
    updateBlindState('blind-west', { heightPos: 0, slatPos: 0 });
    updateBlindState('blind-south', { heightPos: 0, slatPos: 0 });
    updateBlindState('blinds-all', { heightPos: 0, slatPos: 0 });
  }
});

test('KNX desk-light uses DPT 5.004 raw 0..100 encoding, omits trailing switchGA=ON on brightness>0, and decodes raw incoming dim byte', async () => {
  // 1. Verify dimGA 0/0/96 is registered as DPT 5.004
  const resolved = resolveGroupAddress('0/0/96');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].deviceId, 'desk-light');
  assert.equal(resolved[0].role, 'dim');
  assert.equal(resolved[0].dpt, '5.004');

  // Verify knxultimate DPT 5.004 encodes raw 0..100 byte without x2.55 scaling
  for (const val of [0, 5, 35, 75, 100]) {
    const apdu: any = {};
    dptlib.populateAPDU(val, apdu, '5.004');
    assert.deepEqual(apdu.data, Buffer.from([val]));
  }

  const writes: Array<{ ga: string; value: unknown; dpt: string; rawByte?: number }> = [];
  const knx = new KnxService({
    networkCheckIntervalMs: 0,
    startupReadIntervalMs: 60000,
    resolveLocalIp: () => '192.0.2.25',
    createClient: (options) => {
      const emitter = new EventEmitter() as any;
      emitter._options = options;
      emitter.Connect = () => emitter.emit(KNXClientEvents.connected);
      emitter.Disconnect = async () => {};
      emitter.read = async () => {};
      emitter.write = async (ga: string, value: unknown, dpt: string) => {
        const apdu: any = {};
        dptlib.populateAPDU(value, apdu, dpt);
        writes.push({
          ga,
          value,
          dpt,
          rawByte: Buffer.isBuffer(apdu.data) ? apdu.data[0] : undefined,
        });
      };
      return emitter;
    },
  });

  const devService = new DeviceService(knx);
  knx.start();
  try {
    // Start OFF at brightness 0
    updateLightState('desk-light', { on: false, brightness: 0 });

    // brightness: 5 -> ONLY 0/0/96 with raw 5 (DPT 5.004), NO 0/0/95 switchGA=ON
    writes.length = 0;
    const res5 = await devService.executeCommand('desk-light', { brightness: 5 });
    assert.deepEqual(writes, [{ ga: '0/0/96', value: 5, dpt: '5.004', rawByte: 5 }]);
    assert.equal(res5.state.on, true);
    assert.equal(res5.state.brightness, 5);

    // brightness: 75 -> ONLY 0/0/96 with raw 75 (DPT 5.004)
    writes.length = 0;
    const res75 = await devService.executeCommand('desk-light', { brightness: 75 });
    assert.deepEqual(writes, [{ ga: '0/0/96', value: 75, dpt: '5.004', rawByte: 75 }]);
    assert.equal(res75.state.on, true);
    assert.equal(res75.state.brightness, 75);

    // brightness: 100 -> ONLY 0/0/96 with raw 100 (DPT 5.004)
    writes.length = 0;
    const res100 = await devService.executeCommand('desk-light', { brightness: 100 });
    assert.deepEqual(writes, [{ ga: '0/0/96', value: 100, dpt: '5.004', rawByte: 100 }]);
    assert.equal(res100.state.on, true);
    assert.equal(res100.state.brightness, 100);

    // { on: true, brightness: 35 } -> ONLY 0/0/96 with raw 35 (DPT 5.004), NO 0/0/95=ON
    writes.length = 0;
    const res35 = await devService.executeCommand('desk-light', { on: true, brightness: 35 });
    assert.deepEqual(writes, [{ ga: '0/0/96', value: 35, dpt: '5.004', rawByte: 35 }]);
    assert.equal(res35.state.on, true);
    assert.equal(res35.state.brightness, 35);

    // brightness: 0 -> writes 0/0/96=0 (DPT 5.004) AND 0/0/95=false (DPT 1.001)
    writes.length = 0;
    const res0 = await devService.executeCommand('desk-light', { brightness: 0 });
    assert.deepEqual(writes, [
      { ga: '0/0/96', value: 0, dpt: '5.004', rawByte: 0 },
      { ga: '0/0/95', value: false, dpt: '1.001', rawByte: 0 },
    ]);
    assert.equal(res0.state.on, false);
    assert.equal(res0.state.brightness, 0);

    // Pure switch command { on: true } still writes 0/0/95 (DPT 1.001)
    writes.length = 0;
    const resSwitchOn = await devService.executeCommand('desk-light', { on: true });
    assert.deepEqual(writes, [{ ga: '0/0/95', value: true, dpt: '1.001', rawByte: 1 }]);
    assert.equal(resSwitchOn.state.on, true);

    // Incoming 0/0/96 raw byte 40 decodes as brightness 40 (NOT 40/255*100 = 16)
    knx.handleIncomingTelegram('0/0/96', Buffer.from([40]));
    const afterIncoming = devService.getDevice('desk-light')!;
    assert.equal(afterIncoming.state.brightness, 40);
    assert.equal(afterIncoming.state.on, true);

    // Incoming 0/0/96 raw byte 0 decodes as brightness 0, on: false
    knx.handleIncomingTelegram('0/0/96', Buffer.from([0]));
    const afterZero = devService.getDevice('desk-light')!;
    assert.equal(afterZero.state.brightness, 0);
    assert.equal(afterZero.state.on, false);
  } finally {
    await knx.stop();
    updateLightState('desk-light', { on: false, brightness: 0 });
  }
});
