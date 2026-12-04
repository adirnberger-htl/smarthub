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
  assert.equal(writes.length, 2); // switchGA + altSwitchGA on ceiling-light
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

test('devRouter endpoint is defined', () => {
  assert.ok(devRouter);
  const routes = devRouter.stack.map((layer: any) => layer.route?.path).filter(Boolean);
  assert.ok(routes.includes('/api/dev/status'), 'Route /api/dev/status should exist');
});
