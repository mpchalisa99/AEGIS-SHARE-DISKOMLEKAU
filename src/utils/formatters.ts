const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateAegisId(): string {
  let code = '';
  const array = new Uint32Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(array);
    for (let i = 0; i < 4; i++) {
      code += ID_ALPHABET[array[i] % ID_ALPHABET.length];
    }
  } else {
    for (let i = 0; i < 4; i++) {
      code += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
    }
  }
  return `AEGIS-${code}`;
}

export function extractTargetPeerId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Try parsing as URL first (e.g. https://app.vercel.app/?targetId=AEGIS-7K9M&autoConnect=true)
  try {
    const url = new URL(trimmed);
    const paramId =
      url.searchParams.get('targetId') ||
      url.searchParams.get('target') ||
      url.searchParams.get('peerId') ||
      url.searchParams.get('connect');
    if (paramId) {
      return paramId.trim().toUpperCase();
    }
  } catch {
    // Not a valid full URL; continue checking direct ID patterns
  }

  // Match AEGIS-XXXX anywhere in string
  const aegisMatch = trimmed.toUpperCase().match(/AEGIS-[A-Z0-9]{4,8}/);
  if (aegisMatch) {
    return aegisMatch[0];
  }

  // If user typed just the 4-char suffix (e.g. 7K9M), normalize to AEGIS-7K9M
  if (/^[A-Za-z0-9]{4}$/.test(trimmed)) {
    return `AEGIS-${trimmed.toUpperCase()}`;
  }

  // Allow arbitrary PeerJS IDs if manually entered
  if (/^[A-Za-z0-9_-]{3,40}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export function buildPairingUrl(peerId: string): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.origin);
  url.searchParams.set('targetId', peerId);
  url.searchParams.set('autoConnect', 'true');
  return url.toString();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0.0 MB/s';
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
}

export function formatEta(remainingBytes: number, speedBps: number): string {
  if (!Number.isFinite(remainingBytes) || !Number.isFinite(speedBps) || speedBps <= 1024) {
    return '--:--';
  }
  const seconds = Math.ceil(remainingBytes / speedBps);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'file_diterima';
}

export function getFileCategoryTag(name: string, mimeType: string): {
  label: string;
  accent: 'gold' | 'emerald' | 'sky' | 'red' | 'slate';
} {
  const lower = name.toLowerCase();
  if (lower.endsWith('.apk') || mimeType === 'application/vnd.android.package-archive') {
    return { label: 'APK', accent: 'gold' };
  }
  if (mimeType.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/.test(lower)) {
    return { label: 'IMG', accent: 'emerald' };
  }
  if (mimeType.startsWith('video/') || /\.(mp4|mkv|webm|mov)$/.test(lower)) {
    return { label: 'VID', accent: 'sky' };
  }
  if (/\.(zip|rar|7z|tar|gz)$/.test(lower)) {
    return { label: 'ARC', accent: 'gold' };
  }
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|csv|json)$/.test(lower)) {
    return { label: 'DOC', accent: 'sky' };
  }
  return { label: 'BIN', accent: 'slate' };
}
