import {
  BatchFileItem,
  HotspotProfile,
  HotspotQRPayload,
  LocalSessionQRPayload,
  OfflinePollingState,
  RuntimeEnvironment,
  WifiSecurityType,
} from '../types/p2p';
import { sanitizeFileName } from '../utils/formatters';
import {
  getCapacitorPlatformName,
  isCapacitorNativePlatform,
} from './aegisWifiMasterPlugin';

export const OFFLINE_CHUNK_SIZE = 128 * 1024; // 128 KB binary chunks
export const OFFLINE_HIGH_WATER_MARK = 1024 * 1024; // 1 MB backpressure limit
export const OFFLINE_LOW_WATER_MARK = 256 * 1024; // 256 KB resume threshold
export const DEFAULT_POLL_INTERVAL_MS = 500;
export const DEFAULT_POLL_MAX_ATTEMPTS = 36; // 36 * 500ms = 18 seconds

const PROFILE_STORAGE_KEY = 'aegis_hotspot_profile_v2';
const PROTOCOL_HOTSPOT_ID = 'AEGIS-HOTSPOT-P2P-V1' as const;
const PROTOCOL_LOCAL_SESSION_ID = 'AEGIS-LOCAL-SESSION-V1' as const;
const LOCAL_BUS_CHANNEL_NAME = 'aegis-local-session-bus-v1';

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
  if (!isCapacitorNativePlatform()) return null;
  const cap = (window as CapacitorWindow).Capacitor;
  return cap?.Plugins?.AegisHotspot ?? null;
}

export function detectRuntimeEnvironment(): RuntimeEnvironment {
  if (typeof window === 'undefined') return 'web';
  if (isCapacitorNativePlatform()) {
    const platform = getCapacitorPlatformName().toLowerCase();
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
      return 'PWA Offline Ready';
    default:
      return 'Browser Lokal (Tanpa Internet)';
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
    // Ignore storage quota errors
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
 * Deteksi IP lokal murni tanpa STUN internet (Capacitor native atau host ICE candidate lokal).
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
      // Fallback to zero-STUN probe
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

        const timer = setTimeout(() => finish(null), 1200);

        pc.onicecandidate = (ev) => {
          if (!ev.candidate?.candidate) return;
          const ipMatch = ev.candidate.candidate.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
          if (ipMatch && isPrivateLanIpv4(ipMatch[1])) {
            clearTimeout(timer);
            finish(ipMatch[1]);
          }
        };

        pc.createDataChannel('aegis-local-probe');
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
      // mDNS privacy mask active
    }
  }

  if (typeof window !== 'undefined' && isPrivateLanIpv4(window.location.hostname)) {
    return { ip: window.location.hostname, detected: true, source: 'fallback' };
  }

  return { ip: '192.168.43.1', detected: false, source: 'fallback' };
}

/**
 * Menghasilkan payload QR JSON sesi lokal 100% tanpa link/URL internet.
 */
export function buildLocalSessionQRPayload(options: {
  sessionId: string;
  masterName: string;
  localHint?: string;
  endpointId?: string;
  profile?: HotspotProfile;
  stagedFiles?: BatchFileItem[];
}): LocalSessionQRPayload {
  const {
    sessionId,
    masterName,
    localHint,
    endpointId,
    profile,
    stagedFiles = [],
  } = options;

  const cleanSession = sessionId.trim().toUpperCase() || generateRoomToken();
  const resolvedHint =
    localHint?.trim() ||
    (profile ? `${profile.ip}:${profile.port}` : '192.168.43.1:8765');

  return {
    protocol: PROTOCOL_LOCAL_SESSION_ID,
    sessionId: cleanSession,
    masterName: masterName.trim() || `DISKOMLEKAU-${cleanSession}`,
    localHint: resolvedHint,
    endpointId: (endpointId || cleanSession).trim().toUpperCase(),
    timestamp: Date.now(),
    ...(profile
      ? {
          ssid: profile.ssid,
          password: profile.password || undefined,
          security: profile.security,
          port: profile.port,
        }
      : {}),
    ...(stagedFiles.length > 0
      ? {
          stagedCount: stagedFiles.length,
          stagedTotalSize: stagedFiles.reduce((acc, f) => acc + f.size, 0),
        }
      : {}),
  };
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
    protocol: PROTOCOL_HOTSPOT_ID,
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

function normalizeLocalSessionObject(raw: unknown): LocalSessionQRPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // 1. Primary format: AEGIS-LOCAL-SESSION-V1
  if (obj.protocol === PROTOCOL_LOCAL_SESSION_ID) {
    const sessionId =
      typeof obj.sessionId === 'string' ? obj.sessionId.trim().toUpperCase() : '';
    if (!sessionId) return null;

    const endpointId =
      typeof obj.endpointId === 'string' && obj.endpointId.trim()
        ? obj.endpointId.trim().toUpperCase()
        : sessionId;
    const masterName =
      typeof obj.masterName === 'string' && obj.masterName.trim()
        ? obj.masterName.trim()
        : `MASTER-${sessionId}`;
    const localHint =
      typeof obj.localHint === 'string' && obj.localHint.trim()
        ? obj.localHint.trim()
        : '192.168.43.1:8765';
    const timestamp = Number(obj.timestamp) || Date.now();

    return {
      protocol: PROTOCOL_LOCAL_SESSION_ID,
      sessionId,
      masterName,
      localHint,
      endpointId,
      timestamp,
      ssid: typeof obj.ssid === 'string' ? obj.ssid : undefined,
      password: typeof obj.password === 'string' ? obj.password : undefined,
      security:
        obj.security === 'WPA' || obj.security === 'WEP' || obj.security === 'nopass'
          ? obj.security
          : undefined,
      port: Number.isInteger(Number(obj.port)) ? Number(obj.port) : undefined,
      stagedCount: typeof obj.stagedCount === 'number' ? obj.stagedCount : undefined,
      stagedTotalSize:
        typeof obj.stagedTotalSize === 'number' ? obj.stagedTotalSize : undefined,
    };
  }

  // 2. Compatible conversion from AEGIS-HOTSPOT-P2P-V1 JSON
  const hotspot = normalizeHotspotObject(obj);
  if (hotspot) {
    return {
      protocol: PROTOCOL_LOCAL_SESSION_ID,
      sessionId: hotspot.localEndpoint.roomToken,
      masterName: hotspot.ssid,
      localHint: `${hotspot.localEndpoint.ip}:${hotspot.localEndpoint.port}`,
      endpointId: hotspot.localEndpoint.roomToken,
      timestamp: Date.now(),
      ssid: hotspot.ssid,
      password: hotspot.password || undefined,
      security: hotspot.security,
      port: hotspot.localEndpoint.port,
      stagedCount: hotspot.stagedSummary.count,
      stagedTotalSize: hotspot.stagedSummary.totalSize,
    };
  }

  return null;
}

function normalizeHotspotObject(raw: unknown): HotspotQRPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.protocol !== PROTOCOL_HOTSPOT_ID) return null;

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
    protocol: PROTOCOL_HOTSPOT_ID,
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

/**
 * Mengurai teks hasil scan QR Sesi Lokal (100% offline JSON atau kode sesi lokal).
 */
export function parseLocalSessionQRString(rawText: string): LocalSessionQRPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    const parsed = normalizeLocalSessionObject(JSON.parse(trimmed));
    if (parsed) return parsed;
  } catch {
    // Check embedded JSON or raw session token below
  }

  try {
    const startIdx = trimmed.indexOf('{');
    const endIdx = trimmed.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      const parsed = normalizeLocalSessionObject(JSON.parse(trimmed.slice(startIdx, endIdx + 1)));
      if (parsed) return parsed;
    }
  } catch {
    // ignore
  }

  const aegisMatch = trimmed.toUpperCase().match(/^AEGIS-[A-Z0-9]{4,8}$/);
  if (aegisMatch) {
    return buildLocalSessionQRPayload({
      sessionId: aegisMatch[0],
      masterName: `MASTER-${aegisMatch[0]}`,
      localHint: '192.168.43.1:8765',
      endpointId: aegisMatch[0],
    });
  }

  return null;
}

export function parseHotspotQRString(rawText: string): HotspotQRPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    const raw = JSON.parse(trimmed);
    const directHotspot = normalizeHotspotObject(raw);
    if (directHotspot) return directHotspot;

    const localSess = normalizeLocalSessionObject(raw);
    if (localSess) return localSessionToHotspotPayload(localSess);
  } catch {
    // continue
  }

  try {
    const startIdx = trimmed.indexOf('{');
    const endIdx = trimmed.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      const slice = JSON.parse(trimmed.slice(startIdx, endIdx + 1));
      const directHotspot = normalizeHotspotObject(slice);
      if (directHotspot) return directHotspot;
      const localSess = normalizeLocalSessionObject(slice);
      if (localSess) return localSessionToHotspotPayload(localSess);
    }
  } catch {
    // ignore
  }

  return null;
}

export function localSessionToHotspotPayload(session: LocalSessionQRPayload): HotspotQRPayload {
  const [hostIpRaw, hostPortRaw] = (session.localHint || '192.168.43.1:8765').split(':');
  const parsedIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostIpRaw || '')
    ? hostIpRaw
    : '192.168.43.1';
  const parsedPort = Number(hostPortRaw) || session.port || 8765;

  return {
    protocol: PROTOCOL_HOTSPOT_ID,
    ssid: session.ssid || session.masterName || 'AEGIS-HOTSPOT',
    password: session.password || '',
    security: session.security || (session.password ? 'WPA' : 'nopass'),
    localEndpoint: {
      ip: parsedIp,
      port: parsedPort,
      roomToken: session.sessionId,
    },
    autoSend: true,
    stagedSummary: {
      count: session.stagedCount || 0,
      totalSize: session.stagedTotalSize || 0,
      files: [],
    },
  };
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
          message: `Terhubung otomatis ke hotspot "${payload.ssid}" via APK Native.`,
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
      // Fallback below
    }
  }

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
        message: `Pengaturan Wi-Fi dibuka. Pilih SSID "${payload.ssid}"${payload.password ? ' (password disalin).' : '.'}`,
      };
    } catch {
      // fallback
    }
  }

  if (isAndroidBrowser() && typeof document !== 'undefined') {
    const link = document.createElement('a');
    link.href = 'intent:#Intent;action=android.settings.WIFI_SETTINGS;end';
    link.rel = 'noopener noreferrer';
    link.click();
    return {
      status: 'settings-intent',
      message: `Mengarahkan ke Pengaturan Wi-Fi Android. Sambungkan ke "${payload.ssid}"${payload.password ? ' (password disalin).' : '.'}`,
    };
  }

  return {
    status: 'manual-required',
    message: `Buka Pengaturan Wi-Fi perangkat dan sambungkan ke "${payload.ssid}"${payload.password ? ' (password disalin ke clipboard).' : ' (tanpa password).'}`,
  };
}

// ============================================================================
// BROWSER / PWA LOCAL FALLBACK BUS (1-TO-MANY TANPA INTERNET VIA BROADCASTCHANNEL)
// ============================================================================

type LocalBusSignalMessage =
  | {
      kind: 'master-announce';
      sessionId: string;
      masterId: string;
      masterName: string;
      localHint: string;
      timestamp: number;
    }
  | {
      kind: 'master-stop';
      masterId: string;
      sessionId: string;
    }
  | {
      kind: 'client-discover';
      clientId: string;
      clientName: string;
      targetSessionId?: string;
    }
  | {
      kind: 'client-join';
      clientId: string;
      clientName: string;
      targetSessionId?: string;
    }
  | {
      kind: 'client-leave';
      clientId: string;
      sessionId: string;
    }
  | {
      kind: 'master-welcome';
      masterId: string;
      masterName: string;
      sessionId: string;
      targetClientId: string;
    }
  | {
      kind: 'file-start';
      masterId: string;
      targetClientId: string;
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
    }
  | {
      kind: 'file-chunk';
      masterId: string;
      targetClientId: string;
      transferId: string;
      chunk: ArrayBuffer;
      offset: number;
    }
  | {
      kind: 'file-end';
      masterId: string;
      targetClientId: string;
      transferId: string;
    }
  | {
      kind: 'file-cancel';
      masterId: string;
      targetClientId: string;
      transferId: string;
    }
  | {
      kind: 'text-message';
      senderId: string;
      targetId?: string;
      id: string;
      title?: string;
      text: string;
      url?: string;
      timestamp: number;
    };

export interface LocalBusCallbacks {
  onPeerConnected: (peer: { peerId: string; name: string; endpoint?: string }) => void;
  onPeerDisconnected: (peerId: string, reason?: string) => void;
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

interface IncomingBusBuffer {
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

export class LocalBrowserSessionBus {
  private bc: BroadcastChannel | null = null;
  private role: 'idle' | 'master' | 'client' = 'idle';
  private localId = '';
  private localName = '';
  private activeSessionId = '';
  private localHint = 'local-bus';
  private announceTimer: ReturnType<typeof setInterval> | null = null;
  private incoming = new Map<string, IncomingBusBuffer>();
  private knownPeers = new Set<string>();
  private callbacks: LocalBusCallbacks;

  constructor(callbacks: LocalBusCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      this.bc = new BroadcastChannel(LOCAL_BUS_CHANNEL_NAME);
      this.bc.onmessage = (ev) => this.handleMessage(ev.data as LocalBusSignalMessage);
    }
  }

  public destroy(): void {
    this.stop();
    if (this.bc) {
      this.bc.close();
      this.bc = null;
    }
  }

  public stop(): void {
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    if (this.bc && this.role === 'master' && this.localId) {
      this.post({
        kind: 'master-stop',
        masterId: this.localId,
        sessionId: this.activeSessionId,
      });
    } else if (this.bc && this.role === 'client' && this.localId && this.activeSessionId) {
      this.post({
        kind: 'client-leave',
        clientId: this.localId,
        sessionId: this.activeSessionId,
      });
    }
    for (const pid of this.knownPeers) {
      this.callbacks.onPeerDisconnected(pid, 'Sesi lokal dihentikan');
    }
    this.knownPeers.clear();
    this.incoming.clear();
    this.role = 'idle';
    this.activeSessionId = '';
  }

  public startMaster(options: {
    sessionId: string;
    masterName: string;
    localHint: string;
  }): void {
    this.stop();
    this.role = 'master';
    this.localId = options.sessionId;
    this.localName = options.masterName;
    this.activeSessionId = options.sessionId;
    this.localHint = options.localHint;

    const sendAnnounce = () => {
      if (this.role !== 'master') return;
      this.post({
        kind: 'master-announce',
        sessionId: this.activeSessionId,
        masterId: this.localId,
        masterName: this.localName,
        localHint: this.localHint,
        timestamp: Date.now(),
      });
    };

    sendAnnounce();
    this.announceTimer = setInterval(sendAnnounce, 1200);
  }

  public joinMaster(options: {
    clientId: string;
    clientName: string;
    targetSessionId?: string;
  }): void {
    this.stop();
    this.role = 'client';
    this.localId = options.clientId;
    this.localName = options.clientName;
    this.activeSessionId = options.targetSessionId || '';

    const ping = () => {
      if (this.role !== 'client') return;
      this.post({
        kind: 'client-join',
        clientId: this.localId,
        clientName: this.localName,
        targetSessionId: options.targetSessionId,
      });
    };

    ping();
    this.post({
      kind: 'client-discover',
      clientId: this.localId,
      clientName: this.localName,
      targetSessionId: options.targetSessionId,
    });
  }

  public async sendFileToClient(options: {
    targetClientId: string;
    file: File;
    transferId: string;
    isCancelled: () => boolean;
    onProgress: (transferredBytes: number, progress: number, speedBps: number) => void;
  }): Promise<{ speedBps: number }> {
    const { targetClientId, file, transferId, isCancelled, onProgress } = options;
    if (!this.bc) {
      throw new Error('BroadcastChannel lokal tidak tersedia di browser ini');
    }

    const startedAt = Date.now();
    let lastSampleAt = startedAt;
    let lastSampleBytes = 0;
    let lastUiUpdate = 0;
    let currentSpeedBps = 0;

    this.post({
      kind: 'file-start',
      masterId: this.localId,
      targetClientId,
      transferId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
    });

    let offset = 0;
    while (offset < file.size) {
      if (isCancelled()) {
        this.post({
          kind: 'file-cancel',
          masterId: this.localId,
          targetClientId,
          transferId,
        });
        throw new Error('__CANCELLED__');
      }

      const end = Math.min(offset + OFFLINE_CHUNK_SIZE, file.size);
      const chunk = await file.slice(offset, end).arrayBuffer();
      this.post({
        kind: 'file-chunk',
        masterId: this.localId,
        targetClientId,
        transferId,
        chunk,
        offset,
      });
      offset = end;

      const now = Date.now();
      const sampleElapsed = now - lastSampleAt;
      if (sampleElapsed >= 250) {
        currentSpeedBps = ((offset - lastSampleBytes) / sampleElapsed) * 1000;
        lastSampleAt = now;
        lastSampleBytes = offset;
      }
      if (now - lastUiUpdate >= 60 || offset >= file.size) {
        lastUiUpdate = now;
        const pct =
          file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
        const totalElapsed = Math.max(1, now - startedAt);
        const speed = currentSpeedBps || (offset / totalElapsed) * 1000;
        onProgress(offset, pct, speed);
      }

      // Yield briefly to keep UI responsive during large local streams
      await new Promise<void>((r) => setTimeout(r, 2));
    }

    this.post({
      kind: 'file-end',
      masterId: this.localId,
      targetClientId,
      transferId,
    });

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
    if (!this.bc || this.knownPeers.size === 0) return false;
    this.post({
      kind: 'text-message',
      senderId: this.localId,
      ...payload,
    });
    return true;
  }

  private post(msg: LocalBusSignalMessage): void {
    try {
      this.bc?.postMessage(msg);
    } catch {
      // Ignore closed channel
    }
  }

  private handleMessage(msg: LocalBusSignalMessage): void {
    if (!msg || typeof msg !== 'object') return;

    if (this.role === 'master') {
      if (msg.kind === 'client-discover' || msg.kind === 'client-join') {
        if (
          msg.targetSessionId &&
          msg.targetSessionId !== this.activeSessionId
        ) {
          return;
        }
        if (msg.clientId === this.localId) return;

        if (!this.knownPeers.has(msg.clientId)) {
          this.knownPeers.add(msg.clientId);
          this.callbacks.onPeerConnected({
            peerId: msg.clientId,
            name: msg.clientName,
            endpoint: 'Browser Lokal LAN',
          });
        }

        this.post({
          kind: 'master-welcome',
          masterId: this.localId,
          masterName: this.localName,
          sessionId: this.activeSessionId,
          targetClientId: msg.clientId,
        });
      } else if (msg.kind === 'client-leave') {
        if (this.knownPeers.delete(msg.clientId)) {
          this.callbacks.onPeerDisconnected(msg.clientId, 'Penerima keluar dari sesi');
        }
      } else if (msg.kind === 'text-message' && msg.senderId !== this.localId) {
        this.callbacks.onIncomingText({
          peerId: msg.senderId,
          id: msg.id,
          title: msg.title,
          text: msg.text,
          url: msg.url,
          timestamp: msg.timestamp,
        });
      }
      return;
    }

    if (this.role === 'client') {
      if (msg.kind === 'master-announce') {
        if (this.activeSessionId && msg.sessionId !== this.activeSessionId) {
          return;
        }
        if (!this.knownPeers.has(msg.masterId)) {
          this.activeSessionId = msg.sessionId;
          this.post({
            kind: 'client-join',
            clientId: this.localId,
            clientName: this.localName,
            targetSessionId: msg.sessionId,
          });
        }
      } else if (
        msg.kind === 'master-welcome' &&
        msg.targetClientId === this.localId
      ) {
        this.activeSessionId = msg.sessionId;
        if (!this.knownPeers.has(msg.masterId)) {
          this.knownPeers.add(msg.masterId);
          this.callbacks.onPeerConnected({
            peerId: msg.masterId,
            name: msg.masterName,
            endpoint: 'Master Lokal',
          });
        }
      } else if (msg.kind === 'master-stop') {
        if (this.knownPeers.delete(msg.masterId)) {
          this.callbacks.onPeerDisconnected(msg.masterId, 'Wi-Fi Master dihentikan');
        }
      } else if (
        msg.kind === 'file-start' &&
        msg.targetClientId === this.localId
      ) {
        const safeName = sanitizeFileName(msg.name);
        const now = Date.now();
        const localId = `bus-${msg.transferId}`;
        this.incoming.set(msg.transferId, {
          transferId: localId,
          name: safeName,
          size: msg.size,
          mimeType: msg.mimeType || 'application/octet-stream',
          chunks: [],
          receivedBytes: 0,
          startedAt: now,
          lastSampleAt: now,
          lastSampleBytes: 0,
          lastUiUpdate: now,
          currentSpeedBps: 0,
        });
        this.callbacks.onIncomingFileStart({
          peerId: msg.masterId,
          transferId: localId,
          name: safeName,
          size: msg.size,
          mimeType: msg.mimeType || 'application/octet-stream',
        });
      } else if (
        msg.kind === 'file-chunk' &&
        msg.targetClientId === this.localId
      ) {
        const buf = this.incoming.get(msg.transferId);
        if (!buf) return;
        buf.chunks.push(msg.chunk);
        buf.receivedBytes += msg.chunk.byteLength;

        const now = Date.now();
        const sampleElapsed = now - buf.lastSampleAt;
        if (sampleElapsed >= 250) {
          buf.currentSpeedBps =
            ((buf.receivedBytes - buf.lastSampleBytes) / sampleElapsed) * 1000;
          buf.lastSampleAt = now;
          buf.lastSampleBytes = buf.receivedBytes;
        }
        if (now - buf.lastUiUpdate >= 60 || buf.receivedBytes >= buf.size) {
          buf.lastUiUpdate = now;
          const pct =
            buf.size > 0
              ? Math.min(100, Math.round((buf.receivedBytes / buf.size) * 100))
              : 100;
          const totalElapsed = Math.max(1, now - buf.startedAt);
          const speedBps = buf.currentSpeedBps || (buf.receivedBytes / totalElapsed) * 1000;
          this.callbacks.onIncomingFileProgress({
            transferId: buf.transferId,
            receivedBytes: buf.receivedBytes,
            progress: pct,
            speedBps,
          });
        }
      } else if (
        msg.kind === 'file-end' &&
        msg.targetClientId === this.localId
      ) {
        const buf = this.incoming.get(msg.transferId);
        if (!buf) return;
        this.incoming.delete(msg.transferId);
        const blob = new Blob(buf.chunks, { type: buf.mimeType });
        const file = new File([blob], buf.name, {
          type: blob.type,
          lastModified: Date.now(),
        });
        const blobUrl = URL.createObjectURL(blob);
        const durationSec = Math.max(0.05, (Date.now() - buf.startedAt) / 1000);
        const finalSize = buf.size || blob.size;
        this.callbacks.onIncomingFileComplete({
          transferId: buf.transferId,
          blobUrl,
          file,
          size: finalSize,
          speedBps: finalSize / durationSec,
        });
      } else if (
        msg.kind === 'file-cancel' &&
        msg.targetClientId === this.localId
      ) {
        const buf = this.incoming.get(msg.transferId);
        if (buf) {
          this.incoming.delete(msg.transferId);
          this.callbacks.onIncomingFileCancel(buf.transferId);
        }
      } else if (msg.kind === 'text-message' && msg.senderId !== this.localId) {
        this.callbacks.onIncomingText({
          peerId: msg.senderId,
          id: msg.id,
          title: msg.title,
          text: msg.text,
          url: msg.url,
          timestamp: msg.timestamp,
        });
      }
    }
  }
}

// ============================================================================
// KANAL WEBSOCKET LOKAL (LAN / HOTSPOT GATEWAY TANPA INTERNET)
// ============================================================================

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
    transport: 'local-ws' | 'capacitor-master';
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
    const wsUrl = `ws://${ip}:${port}/?token=${encodeURIComponent(roomToken)}&peer=${encodeURIComponent(localPeerId)}`;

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

      if (onEachAttempt && onEachAttempt(attempt)) {
        this.cancelPolling();
        emitPolling('connected', `Tersambung ke sesi lokal ${roomToken}.`);
        return;
      }

      emitPolling(
        'polling',
        `Menjangkau ${endpointLabel} (percobaan ${attempt}/${maxAttempts}) — menunggu jaringan lokal...`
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
            `Tidak dapat menjangkau host ${endpointLabel}. Pastikan terhubung ke hotspot "${payload.ssid}" atau gunakan Bus Lokal.`
          );
          return;
        }
        this.pollTimer = setTimeout(probeOnce, intervalMs);
      };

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
            transport: isCapacitorNativePlatform() ? 'capacitor-master' : 'local-ws',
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
      reason: 'Fallback Browser/PWA aktif (tanpa internet).',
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
