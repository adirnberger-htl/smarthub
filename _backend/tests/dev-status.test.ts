import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { KNXClientEvents } from 'knxultimate';
import {
  globalKnxService,
  KnxService,
  resolveKnxLocalIp,
} from '../src/services/knx-service.js';
import { getWeatherStatus } from '../src/repo/weather-repo.js';
import { getPlacesStatus } from '../src/repo/places-repo.js';
import { getCarRoutingStatus } from '../src/repo/car-router.js';
import devRouter from '../src/routers/dev.js';
import { requireAuth } from '../src/middleware/auth.js';
import { DevLogBuffer, globalDevLogBuffer } from '../src/services/dev-log-buffer.js';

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

  for (const path of ['/api/dev/status', '/api/dev/logs', '/api/dev/logs/stream']) {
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
