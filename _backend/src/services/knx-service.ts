import { EventEmitter } from 'events';
import os from 'os';
import { KNXClient, KNXClientEvents, dptlib } from 'knxultimate';
import {
  getKnxDevice,
  getKnxDeviceWithState,
  getKnxEnvironmentState,
  getStartupReadGroupAddresses,
  KnxDeviceWithState,
  KnxEnvironmentDTO,
  listKnxDevices,
  resolveGroupAddress,
  updateBlindState,
  updateKnxEnvironmentState,
  updateLightState,
} from '../repo/knx-repo.js';

export type BlindAction = 'up' | 'down' | 'stop' | 'stepUp' | 'stepDown';

interface QueuedCommand {
  run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const IPV4_REGEX = /^\d+\.\d+\.\d+\.\d+$/;
const PHYSICAL_IFACE_REGEX =
  /^(en\d+|enp\w+|eno\w+|ens\w+|eth\d+|wlan\d+|wlp\w+|wlx\w+)/i;
const VIRTUAL_IFACE_REGEX =
  /(^|\b)(vnic|vmnet|utun|awdl|bridge|br-|vboxnet|docker|veth|virbr|tap|tun|zt|lo|gif|stf|ap|llw)/i;
const REBIND_ERROR_REGEX =
  /ENETUNREACH|EADDRNOTAVAIL|ENETDOWN|EHOSTUNREACH|EINVAL|cannot add membership/i;

export function resolveKnxLocalIp(
  knxInterface?: string,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | undefined {
  const trimmed = knxInterface?.trim();
  if (trimmed && IPV4_REGEX.test(trimmed)) {
    return trimmed;
  }

  const candidates: Array<{ name: string; address: string }> = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue;
    for (const info of list) {
      const isIPv4 =
        info.family === 'IPv4' || (info.family as unknown) === 4;
      if (isIPv4 && !info.internal && info.address) {
        candidates.push({ name, address: info.address });
        break;
      }
    }
  }

  if (trimmed) {
    return candidates.find((c) => c.name === trimmed)?.address;
  }

  if (candidates.length === 0) {
    return undefined;
  }

  const scoreCandidate = (name: string, ip: string): number => {
    let score = 0;
    if (PHYSICAL_IFACE_REGEX.test(name) || /wi-?fi|ethernet/i.test(name)) {
      score += 100;
    }
    if (
      ip.startsWith('10.') ||
      ip.startsWith('192.168.') ||
      (ip.startsWith('172.') &&
        (() => {
          const second = parseInt(ip.split('.')[1] || '0', 10);
          return second >= 16 && second <= 31;
        })())
    ) {
      score += 40;
    }
    if (ip.startsWith('192.168.')) {
      score += 20;
    }
    if (VIRTUAL_IFACE_REGEX.test(name)) {
      score -= 200;
    }
    if (ip.startsWith('169.254.')) {
      score -= 500;
    }
    return score;
  };

  candidates.sort(
    (a, b) => scoreCandidate(b.name, b.address) - scoreCandidate(a.name, a.address)
  );
  return candidates[0].address;
}

export function decodeBlindPositionPercent(buf: Buffer): { raw: number; percent: number } {
  if (buf.length >= 2) {
    const raw = buf.readUInt16BE(0);
    const sign = (raw & 0x8000) !== 0;
    const exp = (raw >> 11) & 0x0f;
    const mant = sign ? -(~raw & 0x07ff) - 1 : raw & 0x07ff;
    const val = 0.01 * mant * Math.pow(2, exp);
    const percent = Math.max(0, Math.min(100, Math.round(val)));
    return { raw, percent };
  }
  if (buf.length === 1) {
    const raw = buf.readUInt8(0);
    const percent = Math.max(0, Math.min(100, Math.round((raw / 255) * 100)));
    return { raw, percent };
  }
  return { raw: 0, percent: 0 };
}

export interface KnxServiceDeps {
  createClient?: (options: Record<string, unknown>) => any;
  resolveLocalIp?: (knxInterface?: string) => string | undefined;
  networkCheckIntervalMs?: number;
  startupReadIntervalMs?: number;
  minCommandIntervalMs?: number;
  stepDelayMs?: number;
  physAddr?: string;
}

export class KnxService extends EventEmitter {
  private client: any | null = null;
  private enabled = false;
  private connected = false;
  private boundLocalIp: string | null = null;
  private needsRebind = false;
  private reconnecting: Promise<void> | null = null;
  private networkWatchTimer: NodeJS.Timeout | null = null;
  private commandQueue: QueuedCommand[] = [];
  private processingQueue = false;
  private minCommandIntervalMs = 50;
  private startupReadTimer: NodeJS.Timeout | null = null;
  private lastTelegramTimestamp: string | null = null;
  private physAddr: string;
  private readonly createClientFn: (options: Record<string, unknown>) => any;
  private readonly resolveLocalIpFn: (knxInterface?: string) => string | undefined;
  private readonly networkCheckIntervalMs: number;
  private readonly startupReadIntervalMs: number;
  private readonly stepDelayMs: number;

  constructor(deps: KnxServiceDeps = {}) {
    super();
    this.createClientFn =
      deps.createClient ?? ((options) => new KNXClient(options as any));
    this.resolveLocalIpFn = deps.resolveLocalIp ?? resolveKnxLocalIp;
    this.networkCheckIntervalMs = deps.networkCheckIntervalMs ?? 5000;
    this.startupReadIntervalMs = deps.startupReadIntervalMs ?? 280;
    this.minCommandIntervalMs = deps.minCommandIntervalMs ?? 50;
    this.stepDelayMs = deps.stepDelayMs ?? 180;
    this.physAddr = deps.physAddr ?? (process.env.KNX_PHYS_ADDR || '1.2.6');
  }

  public start(): void {
    const envEnabled = (process.env.KNX_ENABLED ?? 'true').toLowerCase();
    this.enabled = envEnabled !== 'false' && envEnabled !== '0' && envEnabled !== 'no';

    if (!this.enabled) {
      console.log('[KNX] Running in mock/dry-run mode (KNX_ENABLED=false)');
      return;
    }

    this.initClient();

    if (this.networkWatchTimer) {
      clearInterval(this.networkWatchTimer);
    }
    if (this.networkCheckIntervalMs > 0) {
      this.networkWatchTimer = setInterval(() => {
        void this.rebindIfNeeded('network-watch');
      }, this.networkCheckIntervalMs);
      this.networkWatchTimer.unref?.();
    }
  }

  private initClient(targetLocalIp?: string): void {
    const ipAddr = process.env.KNX_MULTICAST_IP || '224.0.23.12';
    const ipPort = Number(process.env.KNX_PORT || 3671);
    const physAddr = process.env.KNX_PHYS_ADDR || this.physAddr || '1.2.6';
    this.physAddr = physAddr;
    const knxInterface = process.env.KNX_INTERFACE?.trim() || undefined;
    const localIp = targetLocalIp ?? this.resolveLocalIpFn(knxInterface);

    try {
      const client = this.createClientFn({
        ipAddr,
        ipPort,
        physAddr,
        hostProtocol: 'Multicast',
        KNXQueueSendIntervalMilliseconds: 50,
        suppress_ack_ldatareq: false,
        loglevel: 'error',
        ...(localIp
          ? { localIPAddress: localIp }
          : knxInterface
            ? IPV4_REGEX.test(knxInterface)
              ? { localIPAddress: knxInterface }
              : { interface: knxInterface }
            : {}),
      });

      this.client = client;
      this.boundLocalIp = localIp ?? client?._options?.localIPAddress ?? null;
      this.needsRebind = false;

      client.on(KNXClientEvents.connected, () => {
        if (this.client !== client) return;
        this.connected = true;
        console.log(
          `[KNX] Connected via Multicast ${ipAddr}:${ipPort} (physAddr ${physAddr}, localIp ${this.boundLocalIp ?? 'auto'})`
        );
        this.scheduleStartupStatusReads();
        this.emit('knx-status', this.getConnectionStatus());
      });

      client.on(KNXClientEvents.disconnected, (reason: string) => {
        if (this.client !== client) return;
        this.connected = false;
        console.warn(`[KNX] Disconnected: ${reason}`);
        this.emit('knx-status', this.getConnectionStatus());
      });

      client.on(KNXClientEvents.error, (err: Error & { code?: string }) => {
        if (this.client !== client) return;
        const msg = err?.message || String(err);
        console.error('[KNX] Error:', msg);
        if (
          REBIND_ERROR_REGEX.test(msg) ||
          (err?.code && REBIND_ERROR_REGEX.test(err.code))
        ) {
          this.needsRebind = true;
        }
        this.emit('knx-status', this.getConnectionStatus());
      });

      client.on(KNXClientEvents.indication, (packet: unknown, echoed: boolean) => {
        if (this.client !== client || echoed) return;
        this.handleIndicationPacket(packet);
      });

      client.Connect();
    } catch (err) {
      console.error('[KNX] Failed to initialize KNXClient, falling back to mock state:', err);
      this.client = null;
      this.connected = false;
      this.needsRebind = true;
      this.emit('knx-status', this.getConnectionStatus());
    }
  }

  private async rebindIfNeeded(reason: string): Promise<void> {
    if (!this.enabled) return;

    const knxInterface = process.env.KNX_INTERFACE?.trim() || undefined;
    const currentIp = this.resolveLocalIpFn(knxInterface);
    const ipChanged =
      Boolean(currentIp) && currentIp !== this.boundLocalIp;

    if (!this.needsRebind && !ipChanged && this.client && this.connected) {
      return;
    }

    if (!currentIp && !this.needsRebind) {
      return;
    }

    if (this.reconnecting) {
      return this.reconnecting;
    }

    this.reconnecting = (async () => {
      try {
        console.log(
          `[KNX] Rebinding multicast socket (${reason}): ${this.boundLocalIp ?? 'none'} -> ${currentIp ?? 'auto'}`
        );
        if (this.startupReadTimer) {
          clearTimeout(this.startupReadTimer);
          this.startupReadTimer = null;
        }
        const oldClient = this.client;
        this.client = null;
        this.connected = false;
        if (oldClient) {
          try {
            oldClient.removeAllListeners?.();
            await oldClient.Disconnect?.();
          } catch {
            // Ignore errors closing stale socket
          }
        }

        this.initClient(currentIp);

        const activeClient = this.client;
        if (activeClient && !this.connected) {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 1000);
            timeout.unref?.();
            activeClient.once?.(KNXClientEvents.connected, () => {
              clearTimeout(timeout);
              resolve();
            });
          });
        }
      } finally {
        this.reconnecting = null;
      }
    })();

    return this.reconnecting;
  }

  private async writeTelegram(
    ga: string,
    value: unknown,
    dpt: string
  ): Promise<void> {
    await this.rebindIfNeeded('pre-write');
    if (!this.client) {
      throw new Error('KNX client is not initialized');
    }

    try {
      await this.client.write(ga, value, dpt);
      if (this.needsRebind) {
        throw new Error('Socket marked for rebind during write');
      }
    } catch (err: any) {
      console.warn(
        `[KNX] Write to ${ga} failed (${err?.message ?? err}), rebinding and retrying once...`
      );
      this.needsRebind = true;
      await this.rebindIfNeeded('write-retry');
      if (!this.client) {
        throw err;
      }
      await this.client.write(ga, value, dpt);
    }
  }

  public async stop(): Promise<void> {
    if (this.networkWatchTimer) {
      clearInterval(this.networkWatchTimer);
      this.networkWatchTimer = null;
    }
    if (this.startupReadTimer) {
      clearTimeout(this.startupReadTimer);
      this.startupReadTimer = null;
    }
    if (this.client) {
      const oldClient = this.client;
      this.client = null;
      this.connected = false;
      try {
        oldClient.removeAllListeners?.();
        await oldClient.Disconnect();
      } catch {
        // Ignore disconnect errors on shutdown
      }
      this.emit('knx-status', this.getConnectionStatus());
    }
  }

  public getConnectionStatus() {
    return {
      enabled: this.enabled,
      connected: this.connected,
      protocol: 'Multicast',
      multicastIp: process.env.KNX_MULTICAST_IP || '224.0.23.12',
      port: Number(process.env.KNX_PORT || 3671),
      physAddr: process.env.KNX_PHYS_ADDR || '1.2.6',
      localIp: this.boundLocalIp,
      lastTelegram: this.lastTelegramTimestamp,
      updatedAt: new Date().toISOString(),
    };
  }

  public getStatus() {
    return {
      enabled: this.enabled,
      connected: this.connected,
      protocol: 'Multicast',
      multicastIp: process.env.KNX_MULTICAST_IP || '224.0.23.12',
      port: Number(process.env.KNX_PORT || 3671),
      physAddr: process.env.KNX_PHYS_ADDR || '1.2.6',
      localIp: this.boundLocalIp,
      lastTelegram: this.lastTelegramTimestamp,
      devices: listKnxDevices(),
      environment: getKnxEnvironmentState(),
    };
  }

  public async controlLight(
    id: string,
    payload: { on?: boolean; brightness?: number }
  ): Promise<KnxDeviceWithState> {
    const device = getKnxDevice(id);
    if (!device || (device.type !== 'light' && device.type !== 'outlet')) {
      throw new Error(`Unknown light/outlet device: ${id}`);
    }

    if (payload.brightness !== undefined) {
      if (!device.dimGA) {
        throw new Error(`Device ${id} does not support dimming`);
      }
      const clamped = Math.max(0, Math.min(100, Math.round(payload.brightness)));
      const turningOff = clamped === 0 || payload.on === false;
      const shouldBeOn = !turningOff;
      const dimValue = turningOff ? 0 : clamped;

      if (this.enabled && (this.client || this.needsRebind || this.reconnecting)) {
        await this.enqueueCommand(async () => {
          await this.writeTelegram(device.dimGA!, dimValue, '5.004');
          if (turningOff) {
            await this.writeTelegram(device.switchGA, false, '1.001');
            if (device.altSwitchGA) {
              await this.writeTelegram(device.altSwitchGA, false, '1.001');
            }
          }
        });
      }

      const updated = updateLightState(id, { on: shouldBeOn, brightness: dimValue })!;
      this.emitStateUpdate(updated);
      return updated;
    }

    if (payload.on !== undefined) {
      const onVal = Boolean(payload.on);
      if (this.enabled && (this.client || this.needsRebind || this.reconnecting)) {
        await this.enqueueCommand(async () => {
          await this.writeTelegram(device.switchGA, onVal, '1.001');
          if (device.altSwitchGA) {
            await this.writeTelegram(device.altSwitchGA, onVal, '1.001');
          }
        });
      }

      const updated = updateLightState(id, { on: onVal })!;
      this.emitStateUpdate(updated);
      return updated;
    }

    return getKnxDeviceWithState(id)!;
  }

  public async controlBlind(
    id: string,
    action: BlindAction,
    steps = 1
  ): Promise<KnxDeviceWithState> {
    const device = getKnxDevice(id);
    if (!device || device.type !== 'blind') {
      throw new Error(`Unknown blind device: ${id}`);
    }

    const isMove = action === 'up' || action === 'down';
    const isStep = action === 'stepUp' || action === 'stepDown';
    const targetGA = isMove ? device.moveGA : device.stepStopGA;
    const dpt = isMove ? '1.008' : '1.007';
    // KNX DPT 1.008: 0 = Up, 1 = Down
    // KNX DPT 1.007: 0 = Step Up / Stop, 1 = Step Down
    const bitValue = action === 'down' || action === 'stepDown' ? 1 : 0;
    const pulseCount = isStep
      ? Math.max(1, Math.min(10, Math.round(Number.isFinite(steps) ? steps : 1)))
      : 1;

    if (this.enabled && (this.client || this.needsRebind || this.reconnecting)) {
      await this.enqueueCommand(async () => {
        for (let i = 0; i < pulseCount; i++) {
          await this.writeTelegram(targetGA, bitValue, dpt);
          if (i < pulseCount - 1 && this.stepDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.stepDelayMs));
          }
        }
      });
    }

    const updated = updateBlindState(id, { lastAction: action })!;
    this.emitStateUpdate(updated);
    if (id === 'blinds-all') {
      const west = getKnxDeviceWithState('blind-west');
      const south = getKnxDeviceWithState('blind-south');
      if (west) this.emitStateUpdate(west);
      if (south) this.emitStateUpdate(south);
    }
    return updated;
  }

  public handleIncomingTelegram(ga: string, rawBuffer: Buffer): void {
    const resolutions = resolveGroupAddress(ga);
    if (!resolutions.length) return;

    for (const res of resolutions) {
      if (
        res.role === 'switch' ||
        res.role === 'altSwitch' ||
        res.role === 'status' ||
        res.role === 'altStatus'
      ) {
        const val = Boolean(dptlib.fromBuffer(rawBuffer, dptlib.resolve('1.001')));
        const updated = updateLightState(res.deviceId, { on: val });
        if (updated) this.emitStateUpdate(updated);
      } else if (res.role === 'dim') {
        const decoded = Number(dptlib.fromBuffer(rawBuffer, dptlib.resolve('5.004')));
        if (!Number.isNaN(decoded)) {
          const brightness = Math.max(0, Math.min(100, Math.round(decoded)));
          const updated = updateLightState(res.deviceId, {
            brightness,
            on: brightness > 0,
          });
          if (updated) this.emitStateUpdate(updated);
        }
      } else if (res.role === 'move') {
        const bit = Boolean(dptlib.fromBuffer(rawBuffer, dptlib.resolve('1.008')));
        const updated = updateBlindState(res.deviceId, {
          lastAction: bit ? 'down' : 'up',
        });
        if (updated) this.emitStateUpdate(updated);
      } else if (res.role === 'stepStop') {
        const updated = updateBlindState(res.deviceId, {
          lastAction: 'stop',
        });
        if (updated) this.emitStateUpdate(updated);
      } else if (res.role === 'posHeight' || res.role === 'posSlat') {
        const { raw, percent } = decodeBlindPositionPercent(rawBuffer);
        const updated = updateBlindState(
          res.deviceId,
          res.role === 'posHeight'
            ? { heightPos: percent, rawHeightPos: raw }
            : { slatPos: percent, rawSlatPos: raw }
        );
        if (updated) {
          this.emitStateUpdate(updated);
          if (res.deviceId === 'blind-west' || res.deviceId === 'blind-south') {
            this.syncBlindsAllAggregate(res.role);
          }
        }
      } else if (res.role.startsWith('weather_')) {
        this.handleWeatherTelegram(res.role, rawBuffer);
      }
    }
  }

  private handleWeatherTelegram(role: string, rawBuffer: Buffer): void {
    let env: KnxEnvironmentDTO | null = null;

    if (role === 'weather_raining') {
      const raining = Boolean(dptlib.fromBuffer(rawBuffer, dptlib.resolve('1.001')));
      env = updateKnxEnvironmentState({ raining });
    } else if (role === 'weather_outdoorTemp') {
      const temp = this.decodeFloatValue(rawBuffer, '9.001');
      if (temp !== null) {
        env = updateKnxEnvironmentState({ outdoorTemp: temp });
      }
    } else if (role === 'weather_sunElevation') {
      const elev = this.decodeSunElevation(rawBuffer);
      if (elev !== null) {
        env = updateKnxEnvironmentState({ sunElevation: elev });
      }
    } else if (role === 'weather_sunAzimuth') {
      const az = this.decodeSunAzimuth(rawBuffer);
      if (az !== null) {
        env = updateKnxEnvironmentState({ sunAzimuth: az });
      }
    } else if (role === 'weather_luxSouth4B' || role === 'weather_luxSouth2B') {
      const lux = this.decodeFloatValue(rawBuffer, role.endsWith('4B') ? '14.027' : '9.004');
      if (lux !== null) {
        env = updateKnxEnvironmentState({ luxSouth: lux });
      }
    } else if (role === 'weather_luxWest4B' || role === 'weather_luxWest2B') {
      const lux = this.decodeFloatValue(rawBuffer, role.endsWith('4B') ? '14.027' : '9.004');
      if (lux !== null) {
        env = updateKnxEnvironmentState({ luxWest: lux });
      }
    } else if (role === 'weather_luxMax4B') {
      const lux = this.decodeFloatValue(rawBuffer, '14.027');
      if (lux !== null) {
        env = updateKnxEnvironmentState({ luxMax: lux });
      }
    } else if (role === 'weather_solarRadiation') {
      const rad = this.decodeFloatValue(rawBuffer, '9.024');
      if (rad !== null) {
        env = updateKnxEnvironmentState({ solarRadiation: rad });
      }
    }

    if (env) {
      this.emit('knx-environment', env);
    }
  }

  private decodeSunElevation(buf: Buffer): number | null {
    if (buf.length === 1) {
      const signed = buf.readInt8(0);
      if (signed >= -90 && signed <= 90) {
        return signed;
      }
      const unsigned = buf.readUInt8(0);
      return Math.round(((unsigned / 255) * 90) * 10) / 10;
    }
    return this.decodeFloatValue(buf, '9.001');
  }

  private decodeSunAzimuth(buf: Buffer): number | null {
    if (buf.length === 1) {
      const unsigned = buf.readUInt8(0);
      // Standard KNX 1-byte angle DPT 5.003 scales 0..255 -> 0..360°
      return Math.round(((unsigned * 360) / 255) * 10) / 10;
    }
    return this.decodeFloatValue(buf, '9.001');
  }

  private decodeFloatValue(buf: Buffer, preferredDpt: string): number | null {
    try {
      if (buf.length === 4) {
        const f32 = buf.readFloatBE(0);
        if (Number.isFinite(f32) && Math.abs(f32) < 500000) {
          return f32;
        }
        return buf.readUInt32BE(0);
      }
      if (buf.length === 2) {
        const val = Number(dptlib.fromBuffer(buf, dptlib.resolve(preferredDpt)));
        if (Number.isFinite(val)) return val;
      }
      if (buf.length === 1) {
        return buf.readUInt8(0);
      }
    } catch {
      // Fall through to null
    }
    return null;
  }

  private syncBlindsAllAggregate(role: 'posHeight' | 'posSlat'): void {
    const children = ['blind-west', 'blind-south']
      .map((id) => getKnxDeviceWithState(id))
      .filter(
        (d): d is Extract<KnxDeviceWithState, { type: 'blind' }> =>
          Boolean(d && d.type === 'blind')
      );

    if (role === 'posHeight') {
      const busKnown = children
        .filter((c) => c.state.rawHeightPos !== undefined && c.state.heightPos !== undefined)
        .map((c) => c.state.heightPos!);
      const values =
        busKnown.length > 0
          ? busKnown
          : children
              .filter((c) => c.state.heightPos !== undefined)
              .map((c) => c.state.heightPos!);
      if (values.length > 0) {
        const avg = Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
        const updatedAll = updateBlindState('blinds-all', { heightPos: avg });
        if (updatedAll) this.emitStateUpdate(updatedAll);
      }
    } else {
      const busKnown = children
        .filter((c) => c.state.rawSlatPos !== undefined && c.state.slatPos !== undefined)
        .map((c) => c.state.slatPos!);
      const values =
        busKnown.length > 0
          ? busKnown
          : children
              .filter((c) => c.state.slatPos !== undefined)
              .map((c) => c.state.slatPos!);
      if (values.length > 0) {
        const avg = Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
        const updatedAll = updateBlindState('blinds-all', { slatPos: avg });
        if (updatedAll) this.emitStateUpdate(updatedAll);
      }
    }
  }

  private handleIndicationPacket(packet: any): void {
    try {
      const cemi = packet?.cEMIMessage;
      if (!cemi || !cemi.npdu || !cemi.dstAddress) return;
      const srcAddr = cemi.srcAddress?.toString?.();
      if (srcAddr && srcAddr === this.physAddr) return;
      this.lastTelegramTimestamp = new Date().toISOString();
      if (!cemi.npdu.isGroupWrite && !cemi.npdu.isGroupResponse) return;

      const ga = cemi.dstAddress.toString();
      const dataBuf: Buffer | undefined = cemi.npdu.dataValue;
      if (!dataBuf) return;

      this.handleIncomingTelegram(ga, dataBuf);
    } catch (err) {
      console.error('[KNX] Failed to parse indication telegram:', err);
    }
  }

  private scheduleStartupStatusReads(): void {
    const readTargets = getStartupReadGroupAddresses();
    let index = 0;

    const readNext = () => {
      if (!this.client || !this.connected || index >= readTargets.length) {
        this.startupReadTimer = null;
        return;
      }
      const target = readTargets[index++];
      this.client.read(target.ga).catch((err) => {
        console.warn(`[KNX] Startup read failed for ${target.ga}:`, err?.message ?? err);
      });
      this.startupReadTimer = setTimeout(readNext, this.startupReadIntervalMs);
    };

    this.startupReadTimer = setTimeout(readNext, this.startupReadIntervalMs);
  }

  private enqueueCommand(fn: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.commandQueue.push({ run: fn, resolve, reject });
      this.drainQueue();
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.processingQueue) return;
    this.processingQueue = true;

    while (this.commandQueue.length > 0) {
      const item = this.commandQueue.shift()!;
      try {
        await item.run();
        item.resolve();
      } catch (err) {
        item.reject(err);
      }
      if (this.commandQueue.length > 0) {
        await new Promise((r) => setTimeout(r, this.minCommandIntervalMs));
      }
    }

    this.processingQueue = false;
  }

  private emitStateUpdate(device: KnxDeviceWithState): void {
    this.emit('knx-state', device);
  }
}

export const globalKnxService = new KnxService();
