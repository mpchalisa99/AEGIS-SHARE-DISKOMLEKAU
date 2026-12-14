import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface MasterStartOptions {
  name: string;
  sessionId?: string;
}

export interface MasterStartResult {
  started: boolean;
  sessionId?: string;
  endpointId?: string;
  localHint?: string;
  ssid?: string;
  ip?: string;
  port?: number;
}

export interface JoinMasterOptions {
  name: string;
  sessionId?: string;
  masterName?: string;
  endpointId?: string;
  localHint?: string;
}

export interface JoinMasterResult {
  connected: boolean;
  masterId?: string;
  masterName?: string;
  endpointId?: string;
}

export interface BroadcastFileOptions {
  fileUri: string;
  fileName: string;
  mimeType?: string;
  size?: number;
}

export interface BroadcastFileResult {
  queued: boolean;
  clientCount?: number;
}

export interface PeerConnectedEvent {
  peerId: string;
  name?: string;
  endpointId?: string;
  clientCount?: number;
}

export interface PeerDisconnectedEvent {
  peerId: string;
  reason?: string;
}

export interface TransferProgressEvent {
  transferId?: string;
  peerId?: string;
  fileName: string;
  progress: number;
  transferredBytes?: number;
  totalBytes?: number;
  speedBps?: number;
}

export interface FileReceivedEvent {
  transferId?: string;
  peerId?: string;
  fileName: string;
  fileUri?: string;
  base64Data?: string;
  mimeType?: string;
  size?: number;
}

export interface AegisWifiMasterPlugin {
  startMasterMode(options: MasterStartOptions): Promise<MasterStartResult>;
  stopMasterMode?: () => Promise<void>;
  joinMasterMode(options: JoinMasterOptions): Promise<JoinMasterResult>;
  leaveMasterMode?: () => Promise<void>;
  broadcastFileToClients(options: BroadcastFileOptions): Promise<BroadcastFileResult>;
  addListener(
    eventName: 'peerConnected',
    listenerFunc: (data: PeerConnectedEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'peerDisconnected',
    listenerFunc: (data: PeerDisconnectedEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'transferProgress',
    listenerFunc: (data: TransferProgressEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'fileReceived',
    listenerFunc: (data: FileReceivedEvent) => void
  ): Promise<PluginListenerHandle>;
}

export const AegisWifiMaster =
  registerPlugin<AegisWifiMasterPlugin>('AegisWifiMaster');

export function isCapacitorNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getCapacitorPlatformName(): string {
  try {
    return Capacitor.getPlatform();
  } catch {
    return 'web';
  }
}

export function convertNativeFileSrc(fileUri: string): string {
  try {
    return Capacitor.convertFileSrc(fileUri);
  } catch {
    return fileUri;
  }
}

export async function fileToNativeShareUri(file: File): Promise<string> {
  const withNativePath = file as File & { path?: string; webPath?: string };
  if (withNativePath.path) return withNativePath.path;
  if (withNativePath.webPath) return withNativePath.webPath;

  // For files up to 24 MB, provide a Data URI so Capacitor native Java/Kotlin can decode directly if needed;
  // for larger payloads pass a Blob Object URL to avoid blocking the WebView heap.
  if (file.size <= 24 * 1024 * 1024 && typeof FileReader !== 'undefined') {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      if (dataUrl) return dataUrl;
    } catch {
      // Fallback to Blob URL below
    }
  }

  return URL.createObjectURL(file);
}
