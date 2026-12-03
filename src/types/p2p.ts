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

export interface ConnectedPeerInfo {
  peerId: string;
  status: 'connecting' | 'connected';
  connectedAt: number;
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
