export type OperationalMode = 'online' | 'offline';

export type RuntimeEnvironment =
  | 'web'
  | 'pwa'
  | 'capacitor-android'
  | 'capacitor-ios';

export type ConnectionRouteType =
  | 'lan'
  | 'wan'
  | 'hotspot-ws'
  | 'capacitor-native'
  | 'unknown';

export type PeerLifecycleState =
  | 'initializing'
  | 'ready'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export type TransferDirection = 'outgoing' | 'incoming';

export type TransferStatus =
  | 'queued'
  | 'transferring'
  | 'completed'
  | 'cancelled'
  | 'error';

export type WifiSecurityType = 'WPA' | 'WEP' | 'nopass';

export interface HotspotProfile {
  ssid: string;
  password: string;
  security: WifiSecurityType;
  ip: string;
  port: number;
  roomToken: string;
}

export interface HotspotStagedSummary {
  count: number;
  totalSize: number;
  files: Array<{ name: string; size: number }>;
}

export interface HotspotQRPayload {
  protocol: 'AEGIS-HOTSPOT-P2P-V1';
  ssid: string;
  password: string;
  security: WifiSecurityType;
  localEndpoint: {
    ip: string;
    port: number;
    roomToken: string;
  };
  autoSend: boolean;
  stagedSummary: HotspotStagedSummary;
}

export interface OfflinePollingState {
  active: boolean;
  attempt: number;
  maxAttempts: number;
  intervalMs: number;
  targetEndpoint: string;
  targetSsid: string;
  targetToken: string;
  phase: 'idle' | 'polling' | 'connected' | 'timeout' | 'cancelled';
  message?: string;
}

export interface ConnectedPeerInfo {
  peerId: string;
  status: 'connecting' | 'connected';
  connectedAt: number;
  transport: 'webrtc' | 'local-ws' | 'capacitor-native';
  routeType: ConnectionRouteType;
  endpoint?: string;
}

export interface BatchFileItem {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  file: File;
  addedAt: number;
}

export interface FileTransferItem {
  id: string;
  batchFileId?: string;
  peerId?: string;
  transport?: 'webrtc' | 'local-ws' | 'capacitor-native';
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  status: TransferStatus;
  transferredBytes: number;
  progress: number; // 0 to 100
  speedBps: number; // bytes per second
  startedAt?: number;
  completedAt?: number;
  blobUrl?: string;
  file?: File;
  errorMessage?: string;
}

export interface SharedMessageItem {
  id: string;
  peerId?: string;
  direction: TransferDirection;
  title?: string;
  text: string;
  url?: string;
  timestamp: number;
}

export interface InteropSharePayload {
  title?: string;
  text?: string;
  url?: string;
  files: File[];
}
