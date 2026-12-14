import {
  BatchFileItem,
  HotspotProfile,
  HotspotQRPayload,
  OfflinePollingState,
  RuntimeEnvironment,
  WifiSecurityType,
} from '../types/p2p';
import { sanitizeFileName } from '../utils/formatters';

export const OFFLINE_CHUNK_SIZE = 128 * 1024; // 128 KB binary chunks
export const OFFLINE_HIGH_WATER_MARK = 1024 * 1024; // 1 MB backpressure limit
export const OFFLINE_LOW_WATER_MARK = 256 * 1024; // 256 KB resume threshold
export const DEFAULT_POLL_INTERVAL_MS = 500;
export const DEFAULT_POLL_MAX_ATTEMPTS = 36; // 36 * 500ms = 18 detik (rentang 15–20 detik)

const PROFILE_STORAGE_KEY = 'aegis_hotspot_profile_v2';
const PROTOCOL_ID = 'AEGIS-HOTSPOT-P2P-V1' as const;

/**
 * Interface plugin native Android / iOS siap sambung saat aplikasi
 * dibungkus menjadi APK menggunakan Capacitor (`window.Capacitor.Plugins.AegisHotspot`).
 */
export interface AegisNativeHotspotPlugin {
  getLocalIpAddress?: () => Promise<{ ip: string; ssid?: string }>;
  connectToWifi?: (options: {
    ssid: string;
    password?: string;
    security: WifiSecurityType;
  }) => Promise<{ connected: boolean; message?: string }>;
  openWifiSettings?: () => Promise<void>;
  startLocalServer?: (options: {
    port: number;
    roomToken: string;
  }) => Promise<{ started: boolean; ip: string; port: number }>;
  stopLocalServer?: () => Promise<void>;
  probeEndpoint?: (options: {
    ip: string;
    port: number;
    roomToken: string;
    timeoutMs?: number;
  }) => Promise<{ reachable: boolean }>;
  getActiveHotspotInfo?: () => Promise<{
    ssid?: string;
    password?: string;
    ip?: string;
  }>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      AegisHotspot?: AegisNativeHotspotPlugin;
      [key: string]: unknown;
    };
  };
}

export function getNativeHotspotPlugin(): AegisNativeHotspotPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as CapacitorWindow).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.AegisHotspot ?? null;
}

export function detectRuntimeEnvironment(): RuntimeEnvironment {
  if (typeof window === 'undefined') return 'web';
  const cap = (window as CapacitorWindow).Capacitor;
  if (cap?.isNativePlatform?.()) {
    const platform = cap.getPlatform?.()?.toLowerCase();
    return platform === 'ios' ? 'capacitor-ios' : 'capacitor-android';
  }
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return isStandalone ? 'pwa' : 'web';
}

export function getRuntimeLabel(env: RuntimeEnvironment): string {
  switch (env) {
    case 'capacitor-android':
      return 'APK Native (Capacitor Android)';
    case 'capacitor-ios':
      return 'Native (Capacitor iOS)';
    case 'pwa':
      return 'PWA Terinstal (Offline Ready)';
    default:
      return 'Web Browser (PWA Ready)';
  }
}

export function isAndroidBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent);
}

export function generateRoomToken(fallbackPeerId?: string): string {
  if (fallbackPeerId && /^AEGIS-[A-Z0-9]{4,8}$/i.test(fallbackPeerId)) {
    return fallbackPeerId.toUpperCase();
  }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const buf = new Uint32Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < 4; i++) suffix += alphabet[buf[i] % alphabet.length];
  } else {
    for (let i = 0; i < 4; i++) suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `AEGIS-${suffix}`;
}

export function loadHotspotProfile(defaultPeerId?: string): HotspotProfile {
  const fallback: HotspotProfile = {
    ssid: 'AEGIS-HOTSPOT',
    password: '',
    security: 'nopass',
    ip: '192.168.43.1',
    port: 8765,
    roomToken: generateRoomToken(defaultPeerId),
  };

  if (typeof window === 'undefined') return fallback;

  try {
    const raw =
      localStorage.getItem(PROFILE_STORAGE_KEY) ||
      localStorage.getItem('aegis_hotspot_profile_v1');
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<HotspotProfile>;
    const password = typeof parsed.password === 'string' ? parsed.password : '';
    const security: WifiSecurityType =
      parsed.security === 'WPA' || parsed.security === 'WEP' || parsed.security === 'nopass'
        ? parsed.security
        : password
        ? 'WPA'
        : 'nopass';
    const portNum = Number(parsed.port);
    return {
      ssid: (parsed.ssid || fallback.ssid).trim() || fallback.ssid,
      password,
      security,
      ip: (parsed.ip || fallback.ip).trim() || fallback.ip,
      port: Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : fallback.port,
      roomToken:
        (parsed.roomToken || fallback.roomToken).trim().toUpperCase() || fallback.roomToken,
    };
  } catch {
    return fallback;
  }
}

export function saveHotspotProfile(profile: HotspotProfile): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function isPrivateLanIpv4(ip: string): boolean {
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  const match172 = ip.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

/**
 * Mencoba mendeteksi IP lokal perangkat melalui plugin Capacitor native
 * terlebih dahulu, lalu fallback ke probe ICE candidate host WebRTC (tanpa STUN).
 */
export async function detectLocalIpAddress(): Promise<{
  ip: string;
  detected: boolean;
  source: 'capacitor' | 'webrtc-host' | 'fallback';
  ssid?: string;
}> {
  const plugin = getNativeHotspotPlugin();
  if (plugin?.getLocalIpAddress) {
    try {
      const info = await plugin.getLocalIpAddress();
      if (info?.ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(info.ip)) {
        return { ip: info.ip, detected: true, source: 'capacitor', ssid: info.ssid };
      }
    } catch {
      // Fallback to browser probe
    }
  }

  if (typeof window !== 'undefined' && typeof RTCPeerConnection !== 'undefined') {
    try {
      const probed = await new Promise<string | null>((resolve) => {
        const pc = new RTCPeerConnection({ iceServers: [] });
        let settled = false;
        const finish = (val: string | null) => {
          if (settled) return;
          settled = true;
          try {
            pc.close();
          } catch {
            // ignore
          }
          resolve(val);
        };

        const timer = setTimeout(() => finish(null), 1500);

        pc.onicecandidate = (ev) => {
          if (!ev.candidate?.candidate) return;
          const ipMatch = ev.candidate.candidate.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
          if (ipMatch && isPrivateLanIpv4(ipMatch[1])) {
            clearTimeout(timer);
            finish(ipMatch[1]);
          }
        };

        pc.createDataChannel('aegis-ip-probe');
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer))
          .catch(() => {
            clearTimeout(timer);
            finish(null);
          });
      });

      if (probed) {
        return { ip: probed, detected: true, source: 'webrtc-host' };
      }
    } catch {
      // Modern browsers may mask host IP with mDNS (.local)
    }
  }

  // Fallback standard Android hotspot gateway IP (or current LAN host if served from LAN)
  if (typeof window !== 'undefined' && isPrivateLanIpv4(window.location.hostname)) {
    return { ip: window.location.hostname, detected: true, source: 'fallback' };
  }

  return { ip: '192.168.43.1', detected: false, source: 'fallback' };
}

export function buildHotspotQRPayload(
  profile: HotspotProfile,
  stagedFiles: BatchFileItem[],
  autoSend = true
): HotspotQRPayload {
  const maxListedFiles = 8;
  const listed = stagedFiles.slice(0, maxListedFiles).map((f) => ({
    name: f.name.length > 48 ? `${f.name.slice(0, 45)}...` : f.name,
    size: f.size,
  }));

  return {
    protocol: PROTOCOL_ID,
    ssid: profile.ssid.trim() || 'AEGIS-HOTSPOT',
    password: profile.password || '',
    security: profile.password ? (profile.security === 'nopass' ? 'WPA' : profile.security) : 'nopass',
    localEndpoint: {
      ip: profile.ip.trim() || '192.168.43.1',
      port: Number(profile.port) || 8765,
      roomToken: profile.roomToken.trim().toUpperCase() || generateRoomToken(),
    },
    autoSend,
    stagedSummary: {
      count: stagedFiles.length,
      totalSize: stagedFiles.reduce((acc, f) => acc + f.size, 0),
      files: listed,
    },
  };
}

function escapeWifiField(value: string): string {
  return value.replace(/([\\;,:"'])/g, '\\$1');
}

export function buildWifiUri(
  ssid: string,
  password: string,
  security: WifiSecurityType
): string {
  const effectiveSec: WifiSecurityType = password
    ? security === 'nopass'
      ? 'WPA'
      : security
    : 'nopass';
  return `WIFI:T:${effectiveSec};S:${escapeWifiField(ssid)};P:${escapeWifiField(password || '')};;`;
}

export function buildHotspotShareUrl(payload: HotspotQRPayload): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.origin);
  url.searchParams.set('mode', 'offline');
  const json = JSON.stringify(payload);
  const encoded = btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  url.searchParams.set('hotspot', encoded);
  return url.toString();
}

function decodeBase64Url(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    return decodeURIComponent(escape(atob(normalized + pad)));
  } catch {
    return null;
  }
}

function normalizeHotspotObject(raw: unknown): HotspotQRPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.protocol !== PROTOCOL_ID) return null;

  const ep = obj.localEndpoint as Record<string, unknown> | undefined;
  if (!ep || typeof ep !== 'object') return null;

  const ip = typeof ep.ip === 'string' ? ep.ip.trim() : '';
  const port = Number(ep.port);
  const roomToken =
    typeof ep.roomToken === 'string' ? ep.roomToken.trim().toUpperCase() : '';
  if (!ip || !roomToken) return null;

  const ssid = typeof obj.ssid === 'string' && obj.ssid.trim() ? obj.ssid.trim() : 'AEGIS-HOTSPOT';
  const password = typeof obj.password === 'string' ? obj.password : '';
  const rawSec = obj.security;
  const security: WifiSecurityType =
    rawSec === 'WPA' || rawSec === 'WEP' || rawSec === 'nopass'
      ? rawSec
      : password
      ? 'WPA'
      : 'nopass';

  const summaryRaw = (obj.stagedSummary as Record<string, unknown> | undefined) || {};
  const filesRaw = Array.isArray(summaryRaw.files) ? summaryRaw.files : [];
  const files = filesRaw
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
    .map((f) => ({
      name: typeof f.name === 'string' ? f.name : 'file',
      size: Number(f.size) || 0,
    }));

  return {
    protocol: PROTOCOL_ID,
    ssid,
    password,
    security,
    localEndpoint: {
      ip,
      port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8765,
      roomToken,
    },
    autoSend: obj.autoSend !== false,
    stagedSummary: {
      count: Number(summaryRaw.count) || files.length,
      totalSize:
        Number(summaryRaw.totalSize) || files.reduce((sum, item) => sum + item.size, 0),
      files,
    },
  };
}

export function parseHotspotQRString(rawText: string): HotspotQRPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Direct JSON payload
  try {
    const parsed = normalizeHotspotObject(JSON.parse(trimmed));
    if (parsed) return parsed;
  } catch {
    // continue
  }

  // 2. URL with ?hotspot=<base64url> or JSON param
  try {
    const url = new URL(trimmed);
    const param = url.searchParams.get('hotspot');
    if (param) {
      const decoded = decodeBase64Url(param) || param;
      const parsed = normalizeHotspotObject(JSON.parse(decoded));
      if (parsed) return parsed;
    }
    if (url.searchParams.get('protocol') === PROTOCOL_ID) {
      return normalizeHotspotObject({
        protocol: PROTOCOL_ID,
        ssid: url.searchParams.get('ssid') || 'AEGIS-HOTSPOT',
        password: url.searchParams.get('password') || '',
        security: url.searchParams.get('security') || 'WPA',
        localEndpoint: {
          ip: url.searchParams.get('ip') || '192.168.43.1',
          port: Number(url.searchParams.get('port')) || 8765,
          roomToken: url.searchParams.get('roomToken') || '',
        },
        autoSend: url.searchParams.get('autoSend') !== 'false',
        stagedSummary: {
          count: Number(url.searchParams.get('fileCount')) || 0,
          totalSize: Number(url.searchParams.get('totalSize')) || 0,
          files: [],
        },
      });
    }
  } catch {
    // not a URL
  }

  // 3. Embedded JSON snippet
  try {
    const startIdx = trimmed.indexOf('{');
    const endIdx = trimmed.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      const parsed = normalizeHotspotObject(JSON.parse(trimmed.slice(startIdx, endIdx + 1)));
      if (parsed) return parsed;
    }
  } catch {
    // ignore
  }

  return null;
}

export function parseHotspotFromEncodedParam(param: string): HotspotQRPayload | null {
  const decoded = decodeBase64Url(param) || param;
  return parseHotspotQRString(decoded);
}

export async function connectWifiBridge(payload: HotspotQRPayload): Promise<{
  status: 'native-connected' | 'settings-intent' | 'manual-required';
  message: string;
}> {
  const plugin = getNativeHotspotPlugin();
  if (plugin?.connectToWifi) {
    try {
      const result = await plugin.connectToWifi({
        ssid: payload.ssid,
        password: payload.password || undefined,
        security: payload.security,
      });
      if (result.connected) {
        return {
          status: 'native-connected',
          message: `Terhubung otomatis ke hotspot "${payload.ssid}" via Capacitor Native.`,
        };
      }
      if (plugin.openWifiSettings) {
        await plugin.openWifiSettings();
        return {
          status: 'settings-intent',
          message: result.message || `Membuka pengaturan Wi-Fi untuk menyambung ke "${payload.ssid}".`,
        };
      }
    } catch {
      // Fallback to manual / intent below
    }
  }

  // Copy password to clipboard to speed up manual OS Wi-Fi connection
  if (payload.password && typeof navigator !== 'undefined' && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(payload.password);
    } catch {
      // ignore
    }
  }

  if (plugin?.openWifiSettings) {
    try {
      await plugin.openWifiSettings();
      return {
        status: 'settings-intent',
        message: `Pengaturan Wi-Fi dibuka. Pilih SSID "${payload.ssid}"${payload.password ? ' (password sudah disalin).' : '.'}`,
      };
    } catch {
      // fallback
    }
  }

  if (isAndroidBrowser() && typeof document !== 'undefined') {
    // Standard Android Wi-Fi settings intent (non-blocking hidden anchor click)
    const link = document.createElement('a');
    link.href = 'intent:#Intent;action=android.settings.WIFI_SETTINGS;end';
    link.rel = 'noopener noreferrer';
    link.click();
    return {
      status: 'settings-intent',
      message: `Mengarahkan ke Pengaturan Wi-Fi Android. Sambungkan ke "${payload.ssid}"${payload.password ? ' (password disalin ke clipboard).' : '.'}`,
    };
  }

  return {
    status: 'manual-required',
    message: `Buka Pengaturan Wi-Fi perangkat dan sambungkan ke "${payload.ssid}"${payload.password ? ' (password sudah disalin ke clipboard).' : ' (tanpa password).'}`,
  };
}

export type LocalControlPacket =
  | {
      type: 'hello';
      peerId: string;
      roomToken: string;
      autoSend: boolean;
    }
  | {
      type: 'file-start';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
    }
  | {
      type: 'file-end';
      transferId: string;
    }
  | {
      type: 'file-cancel';
      transferId: string;
    }
  | {
      type: 'text-message';
      id: string;
      title?: string;
      text: string;
      url?: string;
      timestamp: number;
    };

export interface LocalTransportCallbacks {
  onPollingUpdate: (state: OfflinePollingState) => void;
  onConnected: (info: {
    peerId: string;
    endpoint: string;
    transport: 'local-ws' | 'capacitor-native';
  }) => void;
  onDisconnected: (peerId: string, reason?: string) => void;
  onIncomingFileStart: (meta: {
    peerId: string;
    transferId: string;
    name: string;
    size: number;
    mimeType: string;
  }) => void;
  onIncomingFileProgress: (update: {
    transferId: string;
    receivedBytes: number;
    progress: number;
    speedBps: number;
  }) => void;
  onIncomingFileComplete: (result: {
    transferId: string;
    blobUrl: string;
    file: File;
    size: number;
    speedBps: number;
  }) => void;
  onIncomingFileCancel: (transferId: string) => void;
  onIncomingText: (msg: {
    peerId: string;
    id: string;
    title?: string;
    text: string;
    url?: string;
    timestamp: number;
  }) => void;
}

interface IncomingWsBuffer {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  chunks: ArrayBuffer[];
  receivedBytes: number;
  startedAt: number;
  lastSampleAt: number;
  lastSampleBytes: number;
  lastUiUpdate: number;
  currentSpeedBps: number;
}

/**
 * Kanal transport lokal langsung (WebSocket LAN / Hotspot + bridge Capacitor Native)
 * dengan Auto-Retry Polling (500 ms) untuk jeda DHCP dan pengiriman chunk biner 128 KB
 * plus kontrol backpressure `bufferedAmount`.
 */
export class LocalOfflineTransferChannel {
  private ws: WebSocket | null = null;
  private activePeerId: string | null = null;
  private activeEndpoint: string | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollCancelled = false;
  private incoming: IncomingWsBuffer | null = null;
  private callbacks: LocalTransportCallbacks;

  constructor(callbacks: LocalTransportCallbacks) {
    this.callbacks = callbacks;
  }

  public isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public getPeerId(): string | null {
    return this.activePeerId;
  }

  public cancelPolling(): void {
    this.pollCancelled = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public disconnect(silent = false): void {
    this.cancelPolling();
    const prevPeer = this.activePeerId;
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.incoming = null;
    this.activePeerId = null;
    this.activeEndpoint = null;
    if (!silent && prevPeer) {
      this.callbacks.onDisconnected(prevPeer);
    }
  }

  public startPollingConnect(options: {
    payload: HotspotQRPayload;
    localPeerId: string;
    intervalMs?: number;
    maxAttempts?: number;
    onEachAttempt?: (attempt: number) => boolean;
  }): void {
    const {
      payload,
      localPeerId,
      intervalMs = DEFAULT_POLL_INTERVAL_MS,
      maxAttempts = DEFAULT_POLL_MAX_ATTEMPTS,
      onEachAttempt,
    } = options;

    this.disconnect(true);
    this.pollCancelled = false;

    const { ip, port, roomToken } = payload.localEndpoint;
    const endpointLabel = `${ip}:${port}`;
    const isHttpsPage =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    const wsProtocol = isHttpsPage ? 'wss' : 'ws';
    const wsUrl = `${wsProtocol}://${ip}:${port}/?token=${encodeURIComponent(roomToken)}&peer=${encodeURIComponent(localPeerId)}`;

    let attempt = 0;

    const emitPolling = (
      phase: OfflinePollingState['phase'],
      message?: string
    ) => {
      this.callbacks.onPollingUpdate({
        active: phase === 'polling',
        attempt,
        maxAttempts,
        intervalMs,
        targetEndpoint: endpointLabel,
        targetSsid: payload.ssid,
        targetToken: roomToken,
        phase,
        message,
      });
    };

    const probeOnce = () => {
      if (this.pollCancelled) {
        emitPolling('cancelled', 'Auto-retry polling dihentikan.');
        return;
      }

      attempt += 1;

      // Allow caller to short-circuit if WebRTC LAN channel already connected!
      if (onEachAttempt && onEachAttempt(attempt)) {
        this.cancelPolling();
        emitPolling('connected', `Tersambung ke ${roomToken} via jalur lokal.`);
        return;
      }

      emitPolling(
        'polling',
        `Menjangkau ${endpointLabel} (percobaan ${attempt}/${maxAttempts}) — menunggu IP DHCP hotspot...`
      );

      let probeSocket: WebSocket | null = null;
      let finished = false;

      const scheduleNext = () => {
        if (finished) return;
        finished = true;
        if (probeSocket && probeSocket.readyState !== WebSocket.OPEN) {
          try {
            probeSocket.onopen = null;
            probeSocket.onerror = null;
            probeSocket.onclose = null;
            probeSocket.close();
          } catch {
            // ignore
          }
        }
        if (this.pollCancelled) {
          emitPolling('cancelled', 'Auto-retry polling dihentikan.');
          return;
        }
        if (attempt >= maxAttempts) {
          emitPolling(
            'timeout',
            `Tidak dapat menjangkau ${endpointLabel} setelah ${Math.round((maxAttempts * intervalMs) / 1000)} detik. Pastikan HP terhubung ke hotspot "${payload.ssid}".`
          );
          return;
        }
        this.pollTimer = setTimeout(probeOnce, intervalMs);
      };

      // Mixed-content guard: browsers block insecure ws:// from https:// origin
      // In that case, still tick polling so WebRTC LAN / Capacitor probe can succeed smoothly
      const attemptTimeout = setTimeout(scheduleNext, Math.max(420, intervalMs - 40));

      try {
        const ws = new WebSocket(wsUrl);
        probeSocket = ws;
        ws.binaryType = 'arraybuffer';

        ws.onopen = () => {
          if (finished || this.pollCancelled) {
            try {
              ws.close();
            } catch {
              // ignore
            }
            return;
          }
          finished = true;
          clearTimeout(attemptTimeout);
          this.ws = ws;
          this.activePeerId = roomToken;
          this.activeEndpoint = endpointLabel;
          this.attachSocketListeners(ws, roomToken);

          const hello: LocalControlPacket = {
            type: 'hello',
            peerId: localPeerId,
            roomToken,
            autoSend: payload.autoSend,
          };
          ws.send(JSON.stringify(hello));

          emitPolling(
            'connected',
            `Jalur lokal ${endpointLabel} terhubung! Memulai transfer otomatis...`
          );
          this.callbacks.onConnected({
            peerId: roomToken,
            endpoint: endpointLabel,
            transport: getNativeHotspotPlugin() ? 'capacitor-native' : 'local-ws',
          });
        };

        ws.onerror = () => {
          clearTimeout(attemptTimeout);
          scheduleNext();
        };

        ws.onclose = () => {
          if (!finished) {
            clearTimeout(attemptTimeout);
            scheduleNext();
          }
        };
      } catch {
        clearTimeout(attemptTimeout);
        scheduleNext();
      }
    };

    probeOnce();
  }

  private attachSocketListeners(socket: WebSocket, peerId: string): void {
    socket.onmessage = (event) => {
      const data = event.data;
      if (data instanceof ArrayBuffer) {
        this.handleBinaryChunk(data);
        return;
      }
      if (typeof data === 'string') {
        try {
          const packet = JSON.parse(data) as LocalControlPacket;
          this.handleControlPacket(peerId, packet);
        } catch {
          // ignore malformed packet
        }
      }
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
        this.incoming = null;
        const closedPeer = this.activePeerId || peerId;
        this.activePeerId = null;
        this.activeEndpoint = null;
        this.callbacks.onDisconnected(closedPeer, 'Koneksi lokal ditutup');
      }
    };

    socket.onerror = () => {
      if (this.ws === socket) {
        this.ws = null;
        this.incoming = null;
        const closedPeer = this.activePeerId || peerId;
        this.activePeerId = null;
        this.activeEndpoint = null;
        this.callbacks.onDisconnected(closedPeer, 'Gangguan kanal lokal LAN');
      }
    };
  }

  private handleBinaryChunk(buffer: ArrayBuffer): void {
    const active = this.incoming;
    if (!active) return;

    active.chunks.push(buffer);
    active.receivedBytes += buffer.byteLength;

    const now = Date.now();
    const sampleElapsed = now - active.lastSampleAt;
    if (sampleElapsed >= 300) {
      active.currentSpeedBps =
        ((active.receivedBytes - active.lastSampleBytes) / sampleElapsed) * 1000;
      active.lastSampleAt = now;
      active.lastSampleBytes = active.receivedBytes;
    }

    if (now - active.lastUiUpdate >= 70 || active.receivedBytes >= active.size) {
      active.lastUiUpdate = now;
      const pct =
        active.size > 0
          ? Math.min(100, Math.round((active.receivedBytes / active.size) * 100))
          : 100;
      const totalElapsed = Math.max(1, now - active.startedAt);
      const speedBps = active.currentSpeedBps || (active.receivedBytes / totalElapsed) * 1000;
      this.callbacks.onIncomingFileProgress({
        transferId: active.transferId,
        receivedBytes: active.receivedBytes,
        progress: pct,
        speedBps,
      });
    }
  }

  private handleControlPacket(peerId: string, packet: LocalControlPacket): void {
    if (packet.type === 'file-start') {
      const safeName = sanitizeFileName(packet.name);
      const now = Date.now();
      const localId = `ws-${packet.transferId}-${peerId}`;
      this.incoming = {
        transferId: localId,
        name: safeName,
        size: packet.size,
        mimeType: packet.mimeType || 'application/octet-stream',
        chunks: [],
        receivedBytes: 0,
        startedAt: now,
        lastSampleAt: now,
        lastSampleBytes: 0,
        lastUiUpdate: now,
        currentSpeedBps: 0,
      };
      this.callbacks.onIncomingFileStart({
        peerId,
        transferId: localId,
        name: safeName,
        size: packet.size,
        mimeType: packet.mimeType || 'application/octet-stream',
      });
      return;
    }

    if (packet.type === 'file-end') {
      const active = this.incoming;
      const expected = `ws-${packet.transferId}-${peerId}`;
      if (!active || active.transferId !== expected) return;

      const blob = new Blob(active.chunks, {
        type: active.mimeType || 'application/octet-stream',
      });
      const file = new File([blob], active.name, {
        type: blob.type,
        lastModified: Date.now(),
      });
      const blobUrl = URL.createObjectURL(blob);
      const durationSec = Math.max(0.05, (Date.now() - active.startedAt) / 1000);
      const finalSize = active.size || blob.size;

      this.callbacks.onIncomingFileComplete({
        transferId: active.transferId,
        blobUrl,
        file,
        size: finalSize,
        speedBps: finalSize / durationSec,
      });
      this.incoming = null;
      return;
    }

    if (packet.type === 'file-cancel') {
      const expected = `ws-${packet.transferId}-${peerId}`;
      if (this.incoming && this.incoming.transferId === expected) {
        this.callbacks.onIncomingFileCancel(expected);
        this.incoming = null;
      }
      return;
    }

    if (packet.type === 'text-message') {
      this.callbacks.onIncomingText({
        peerId,
        id: packet.id,
        title: packet.title,
        text: packet.text,
        url: packet.url,
        timestamp: packet.timestamp,
      });
    }
  }

  private waitForBackpressure(socket: WebSocket): Promise<void> {
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount <= OFFLINE_HIGH_WATER_MARK) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const poll = setInterval(() => {
        if (
          socket.readyState !== WebSocket.OPEN ||
          socket.bufferedAmount <= OFFLINE_LOW_WATER_MARK
        ) {
          clearInterval(poll);
          resolve();
        }
      }, 20);
    });
  }

  public async sendFileChunked(options: {
    file: File;
    transferId: string;
    isCancelled: () => boolean;
    onProgress: (transferredBytes: number, progress: number, speedBps: number) => void;
  }): Promise<{ speedBps: number }> {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error(`Kanal lokal ${this.activeEndpoint || ''} tidak aktif`);
    }

    const { file, transferId, isCancelled, onProgress } = options;
    const startedAt = Date.now();
    let lastSampleAt = startedAt;
    let lastSampleBytes = 0;
    let lastUiUpdate = 0;
    let currentSpeedBps = 0;

    socket.send(
      JSON.stringify({
        type: 'file-start',
        transferId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
      } satisfies LocalControlPacket)
    );

    let offset = 0;
    while (offset < file.size) {
      if (socket.readyState !== WebSocket.OPEN || this.ws !== socket) {
        throw new Error('Koneksi hotspot lokal terputus saat mengirim file');
      }
      if (isCancelled()) {
        socket.send(
          JSON.stringify({ type: 'file-cancel', transferId } satisfies LocalControlPacket)
        );
        throw new Error('__CANCELLED__');
      }

      await this.waitForBackpressure(socket);

      const end = Math.min(offset + OFFLINE_CHUNK_SIZE, file.size);
      const chunk = await file.slice(offset, end).arrayBuffer();
      socket.send(chunk);
      offset = end;

      const now = Date.now();
      const sampleElapsed = now - lastSampleAt;
      if (sampleElapsed >= 300) {
        currentSpeedBps = ((offset - lastSampleBytes) / sampleElapsed) * 1000;
        lastSampleAt = now;
        lastSampleBytes = offset;
      }

      if (now - lastUiUpdate >= 70 || offset >= file.size) {
        lastUiUpdate = now;
        const pct = file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
        const totalElapsed = Math.max(1, now - startedAt);
        const speed = currentSpeedBps || (offset / totalElapsed) * 1000;
        onProgress(offset, pct, speed);
      }
    }

    socket.send(
      JSON.stringify({ type: 'file-end', transferId } satisfies LocalControlPacket)
    );
    const durationSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
    return { speedBps: file.size / durationSec };
  }

  public sendText(payload: {
    id: string;
    title?: string;
    text: string;
    url?: string;
    timestamp: number;
  }): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(
      JSON.stringify({
        type: 'text-message',
        ...payload,
      } satisfies LocalControlPacket)
    );
    return true;
  }
}

export async function startNativeLocalHost(options: {
  port: number;
  roomToken: string;
}): Promise<{ started: boolean; ip?: string; port?: number; reason?: string }> {
  const plugin = getNativeHotspotPlugin();
  if (!plugin?.startLocalServer) {
    return {
      started: false,
      reason: 'Mode Web/PWA aktif. Server socket lokal otomatis aktif saat dibungkus ke APK Capacitor Android.',
    };
  }
  try {
    const res = await plugin.startLocalServer(options);
    return { started: res.started, ip: res.ip, port: res.port };
  } catch (err) {
    return {
      started: false,
      reason: err instanceof Error ? err.message : 'Gagal menjalankan server lokal native',
    };
  }
}

export async function stopNativeLocalHost(): Promise<void> {
  const plugin = getNativeHotspotPlugin();
  if (!plugin?.stopLocalServer) return;
  try {
    await plugin.stopLocalServer();
  } catch {
    // ignore
  }
}
