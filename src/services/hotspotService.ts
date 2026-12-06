export interface HotspotProfile {
  ssid: string;
  password: string;
  security: 'WPA' | 'WEP' | 'nopass';
  ip: string;
  port: number;
  roomToken: string;
}

export interface HotspotQRPayload {
  protocol: 'AEGIS-HOTSPOT-P2P-V1';
  ssid: string;
  password: string;
  security: 'WPA' | 'WEP' | 'nopass';
  localEndpoint: {
    ip: string;
    port: number;
    roomToken: string;
  };
  autoSend: boolean;
  stagedSummary: {
    count: number;
    totalSize: number;
    files: Array<{ name: string; size: number }>;
  };
}

const STORAGE_KEY = 'aegis_hotspot_profile_v1';

export function loadHotspotProfile(): HotspotProfile {
  if (typeof window === 'undefined') {
    return {
      ssid: 'AEGIS_HOTSPOT_AP',
      password: '',
      security: 'nopass',
      ip: '192.168.43.1',
      port: 3000,
      roomToken: 'AEGIS-HOTSPOT',
    };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ssid: parsed.ssid || 'AEGIS_HOTSPOT_AP',
        password: parsed.password || '',
        security: parsed.security || 'nopass',
        ip: parsed.ip || '192.168.43.1',
        port: Number(parsed.port) || 3000,
        roomToken: parsed.roomToken || 'AEGIS-HOTSPOT',
      };
    }
  } catch {
    // ignore
  }
  return {
    ssid: 'AEGIS_HOTSPOT_AP',
    password: '',
    security: 'nopass',
    ip: '192.168.43.1',
    port: 3000,
    roomToken: 'AEGIS-HOTSPOT',
  };
}

export function saveHotspotProfile(profile: HotspotProfile): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore
  }
}

export function parseHotspotQRString(rawText: string): HotspotQRPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    const obj = JSON.parse(trimmed);
    if (obj && obj.protocol === 'AEGIS-HOTSPOT-P2P-V1' && obj.localEndpoint) {
      return obj as HotspotQRPayload;
    }
  } catch {
    // Not pure JSON, check if it contains protocol tag
  }

  // Also try extracting JSON substring if embedded
  try {
    const startIdx = trimmed.indexOf('{');
    const endIdx = trimmed.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      const sub = trimmed.slice(startIdx, endIdx + 1);
      const obj = JSON.parse(sub);
      if (obj && obj.protocol === 'AEGIS-HOTSPOT-P2P-V1') {
        return obj as HotspotQRPayload;
      }
    }
  } catch {
    // ignore
  }

  return null;
}

export function buildWifiUri(ssid: string, password: string, security: 'WPA' | 'WEP' | 'nopass'): string {
  const sec = security === 'nopass' ? 'nopass' : security;
  const pass = password ? password : '';
  return `WIFI:T:${sec};S:${ssid};P:${pass};;`;
}
