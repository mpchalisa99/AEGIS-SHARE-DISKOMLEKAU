import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Peer, { DataConnection } from 'peerjs';
import {
  BatchFileItem,
  ConnectedPeerInfo,
  ConnectionRouteType,
  FileTransferItem,
  HotspotProfile,
  HotspotQRPayload,
  OfflinePollingState,
  OperationalMode,
  PeerLifecycleState,
  SharedMessageItem,
} from '../types/p2p';
import {
  extractTargetPeerId,
  generateAegisId,
  sanitizeFileName,
} from '../utils/formatters';
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_POLL_MAX_ATTEMPTS,
  LocalOfflineTransferChannel,
  OFFLINE_CHUNK_SIZE,
  OFFLINE_HIGH_WATER_MARK,
  OFFLINE_LOW_WATER_MARK,
  detectRuntimeEnvironment,
  startNativeLocalHost,
  stopNativeLocalHost,
} from '../services/localOfflineTransferService';

const CHUNK_SIZE = OFFLINE_CHUNK_SIZE; // 128 KB binary chunks (shared across both modes)
const HIGH_WATER_MARK = OFFLINE_HIGH_WATER_MARK; // 1 MB backpressure limit
const LOW_WATER_MARK = OFFLINE_LOW_WATER_MARK; // 256 KB resume threshold

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
];

type ControlPacket =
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

interface IncomingTransferBuffer {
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

interface PeerChannelRuntime {
  peerId: string;
  conn: DataConnection;
  status: 'connecting' | 'connected';
  connectedAt: number;
  routeType: ConnectionRouteType;
  isSending: boolean;
  incoming: IncomingTransferBuffer | null;
  queuedBatchIds: Set<string>;
  connectTimeout?: ReturnType<typeof setTimeout>;
}

interface OfflinePeerRuntime {
  peerId: string;
  endpoint: string;
  transport: 'local-ws' | 'capacitor-native';
  connectedAt: number;
  isSending: boolean;
  queuedBatchIds: Set<string>;
}

const INITIAL_POLLING_STATE: OfflinePollingState = {
  active: false,
  attempt: 0,
  maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
  intervalMs: DEFAULT_POLL_INTERVAL_MS,
  targetEndpoint: '',
  targetSsid: '',
  targetToken: '',
  phase: 'idle',
};

async function inspectWebRtcRoute(conn: DataConnection): Promise<ConnectionRouteType> {
  try {
    const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
    if (!pc || typeof pc.getStats !== 'function') return 'unknown';
    const stats = await pc.getStats();
    let localCandidateId: string | null = null;
    let remoteCandidateId: string | null = null;

    stats.forEach((report) => {
      if (
        report.type === 'candidate-pair' &&
        (report.nominated || report.selected || report.state === 'succeeded')
      ) {
        if (report.localCandidateId) localCandidateId = String(report.localCandidateId);
        if (report.remoteCandidateId) remoteCandidateId = String(report.remoteCandidateId);
      }
    });

    if (!localCandidateId && !remoteCandidateId) return 'unknown';

    let localType = '';
    let remoteType = '';
    stats.forEach((report) => {
      if (report.id === localCandidateId && report.candidateType) {
        localType = String(report.candidateType);
      }
      if (report.id === remoteCandidateId && report.candidateType) {
        remoteType = String(report.candidateType);
      }
    });

    if (localType === 'host' && (!remoteType || remoteType === 'host')) {
      return 'lan';
    }
    if (localType || remoteType) {
      return 'wan';
    }
  } catch {
    // ignore stats restrictions
  }
  return 'unknown';
}

export function usePeerTransfer(
  operationalMode: OperationalMode,
  initialAutoTarget?: string | null
) {
  const runtimeEnv = useMemo(() => detectRuntimeEnvironment(), []);

  const [localPeerId, setLocalPeerId] = useState<string>(() => generateAegisId());
  const [peerState, setPeerState] = useState<PeerLifecycleState>('initializing');
  const [remotePeerId, setRemotePeerId] = useState<string | null>(null);
  const [connectedPeers, setConnectedPeers] = useState<ConnectedPeerInfo[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [batchFiles, setBatchFiles] = useState<BatchFileItem[]>([]);
  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [messages, setMessages] = useState<SharedMessageItem[]>([]);
  const [pollingState, setPollingState] = useState<OfflinePollingState>(INITIAL_POLLING_STATE);
  const [nativeHostStatus, setNativeHostStatus] = useState<{
    active: boolean;
    message?: string;
  }>({ active: false });

  const modeRef = useRef<OperationalMode>(operationalMode);
  modeRef.current = operationalMode;

  const peerRef = useRef<Peer | null>(null);
  const channelsRef = useRef<Map<string, PeerChannelRuntime>>(new Map());
  const offlineRuntimeRef = useRef<OfflinePeerRuntime | null>(null);
  const offlineChannelRef = useRef<LocalOfflineTransferChannel | null>(null);
  const cancelledIdsRef = useRef<Set<string>>(new Set());
  const batchFilesRef = useRef<BatchFileItem[]>([]);
  const transfersRef = useRef<FileTransferItem[]>([]);
  const autoTargetHandledRef = useRef<boolean>(false);

  const setBatchFilesSync = useCallback(
    (updater: (prev: BatchFileItem[]) => BatchFileItem[]) => {
      const next = updater(batchFilesRef.current);
      batchFilesRef.current = next;
      setBatchFiles(next);
    },
    []
  );

  const setTransfersSync = useCallback(
    (updater: (prev: FileTransferItem[]) => FileTransferItem[]) => {
      const next = updater(transfersRef.current);
      transfersRef.current = next;
      setTransfers(next);
    },
    []
  );

  const updateTransfer = useCallback(
    (id: string, updater: (item: FileTransferItem) => FileTransferItem) => {
      setTransfersSync((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
    },
    [setTransfersSync]
  );

  const syncPeersSnapshot = useCallback(() => {
    const webrtcList: ConnectedPeerInfo[] = Array.from(channelsRef.current.values()).map(
      (ch) => ({
        peerId: ch.peerId,
        status: ch.status,
        connectedAt: ch.connectedAt,
        transport: 'webrtc',
        routeType: ch.routeType,
      })
    );

    const offlineRt = offlineRuntimeRef.current;
    const list: ConnectedPeerInfo[] = [...webrtcList];
    if (offlineRt && !webrtcList.some((p) => p.peerId === offlineRt.peerId && p.status === 'connected')) {
      list.push({
        peerId: offlineRt.peerId,
        status: 'connected',
        connectedAt: offlineRt.connectedAt,
        transport: offlineRt.transport,
        routeType:
          offlineRt.transport === 'capacitor-native' ? 'capacitor-native' : 'hotspot-ws',
        endpoint: offlineRt.endpoint,
      });
    }

    list.sort((a, b) => a.connectedAt - b.connectedAt);
    setConnectedPeers(list);

    const openPeers = list.filter((p) => p.status === 'connected');
    const connectingPeers = list.filter((p) => p.status === 'connecting');

    if (openPeers.length > 0) {
      setRemotePeerId(openPeers[openPeers.length - 1].peerId);
      setPeerState('connected');
    } else if (connectingPeers.length > 0) {
      setRemotePeerId(connectingPeers[connectingPeers.length - 1].peerId);
      setPeerState('connecting');
    } else {
      setRemotePeerId(null);
      if (modeRef.current === 'offline') {
        setPeerState('ready');
        return;
      }
      const p = peerRef.current;
      if (p && !p.destroyed) {
        setPeerState(p.disconnected ? 'disconnected' : 'ready');
      } else {
        setPeerState('initializing');
      }
    }
  }, []);

  const processOfflineSendQueue = useCallback(async () => {
    const rt = offlineRuntimeRef.current;
    const channel = offlineChannelRef.current;
    if (!rt || !channel || !channel.isOpen() || rt.isSending) return;

    let nextQueued: FileTransferItem | undefined;
    for (let i = transfersRef.current.length - 1; i >= 0; i--) {
      const candidate = transfersRef.current[i];
      if (
        candidate.direction === 'outgoing' &&
        candidate.peerId === rt.peerId &&
        candidate.transport &&
        candidate.transport !== 'webrtc' &&
        candidate.status === 'queued' &&
        candidate.file
      ) {
        nextQueued = candidate;
        break;
      }
    }

    if (!nextQueued || !nextQueued.file) return;

    rt.isSending = true;
    const transferId = nextQueued.id;
    const file = nextQueued.file;
    const startedAt = Date.now();

    updateTransfer(transferId, (item) => ({
      ...item,
      status: 'transferring',
      startedAt,
      transferredBytes: 0,
      progress: 0,
      speedBps: 0,
    }));

    try {
      const { speedBps } = await channel.sendFileChunked({
        file,
        transferId,
        isCancelled: () => cancelledIdsRef.current.has(transferId),
        onProgress: (transferredBytes, progress, liveSpeed) => {
          updateTransfer(transferId, (item) => ({
            ...item,
            transferredBytes,
            progress,
            speedBps: liveSpeed,
          }));
        },
      });

      updateTransfer(transferId, (item) => ({
        ...item,
        status: 'completed',
        transferredBytes: file.size,
        progress: 100,
        speedBps,
        completedAt: Date.now(),
      }));
    } catch (err) {
      if (err instanceof Error && err.message === '__CANCELLED__') {
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'cancelled',
          speedBps: 0,
        }));
      } else {
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'error',
          speedBps: 0,
          errorMessage: err instanceof Error ? err.message : 'Gagal mengirim via hotspot lokal',
        }));
      }
    } finally {
      if (offlineRuntimeRef.current === rt) {
        rt.isSending = false;
        setTimeout(() => processOfflineSendQueue(), 10);
      }
    }
  }, [updateTransfer]);

  const enqueueBatchForOfflineChannel = useCallback(() => {
    const rt = offlineRuntimeRef.current;
    const channel = offlineChannelRef.current;
    if (!rt || !channel || !channel.isOpen()) return;

    const itemsToAdd: FileTransferItem[] = [];
    for (const batchItem of batchFilesRef.current) {
      if (!rt.queuedBatchIds.has(batchItem.id)) {
        rt.queuedBatchIds.add(batchItem.id);
        itemsToAdd.push({
          id: `${batchItem.id}-ws-${rt.peerId}-${Math.random().toString(36).slice(2, 6)}`,
          batchFileId: batchItem.id,
          peerId: rt.peerId,
          transport: rt.transport,
          name: batchItem.name,
          size: batchItem.size,
          mimeType: batchItem.mimeType,
          direction: 'outgoing',
          status: 'queued',
          transferredBytes: 0,
          progress: 0,
          speedBps: 0,
          file: batchItem.file,
        });
      }
    }

    if (itemsToAdd.length > 0) {
      setTransfersSync((prev) => [...itemsToAdd.reverse(), ...prev]);
      processOfflineSendQueue();
    }
  }, [processOfflineSendQueue, setTransfersSync]);

  // Initialize LocalOfflineTransferChannel singleton once
  useEffect(() => {
    const channel = new LocalOfflineTransferChannel({
      onPollingUpdate: (state) => setPollingState(state),
      onConnected: ({ peerId, endpoint, transport }) => {
        offlineRuntimeRef.current = {
          peerId,
          endpoint,
          transport,
          connectedAt: Date.now(),
          isSending: false,
          queuedBatchIds: new Set(),
        };
        setErrorMessage(null);
        syncPeersSnapshot();
        setTimeout(() => enqueueBatchForOfflineChannel(), 50);
      },
      onDisconnected: (peerId) => {
        if (offlineRuntimeRef.current?.peerId === peerId) {
          offlineRuntimeRef.current = null;
          setTransfersSync((prev) =>
            prev.map((item) =>
              item.peerId === peerId &&
              item.transport &&
              item.transport !== 'webrtc' &&
              item.direction === 'outgoing' &&
              item.status === 'queued'
                ? { ...item, status: 'cancelled' }
                : item
            )
          );
          syncPeersSnapshot();
        }
      },
      onIncomingFileStart: ({ peerId, transferId, name, size, mimeType }) => {
        const newItem: FileTransferItem = {
          id: transferId,
          peerId,
          transport: offlineRuntimeRef.current?.transport || 'local-ws',
          name,
          size,
          mimeType,
          direction: 'incoming',
          status: 'transferring',
          transferredBytes: 0,
          progress: 0,
          speedBps: 0,
          startedAt: Date.now(),
        };
        setTransfersSync((prev) => [newItem, ...prev]);
      },
      onIncomingFileProgress: ({ transferId, receivedBytes, progress, speedBps }) => {
        updateTransfer(transferId, (item) => ({
          ...item,
          transferredBytes: receivedBytes,
          progress,
          speedBps,
        }));
      },
      onIncomingFileComplete: ({ transferId, blobUrl, file, size, speedBps }) => {
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'completed',
          transferredBytes: size,
          progress: 100,
          speedBps,
          completedAt: Date.now(),
          blobUrl,
          file,
        }));
      },
      onIncomingFileCancel: (transferId) => {
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'cancelled',
          speedBps: 0,
        }));
      },
      onIncomingText: (msg) => {
        setMessages((prev) => [
          {
            id: msg.id,
            peerId: msg.peerId,
            direction: 'incoming',
            title: msg.title,
            text: msg.text,
            url: msg.url,
            timestamp: msg.timestamp,
          },
          ...prev,
        ]);
      },
    });

    offlineChannelRef.current = channel;
    return () => {
      channel.disconnect(true);
      offlineChannelRef.current = null;
    };
  }, [enqueueBatchForOfflineChannel, setTransfersSync, syncPeersSnapshot, updateTransfer]);

  const closePeerChannel = useCallback(
    (peerId: string) => {
      let changed = false;
      const runtime = channelsRef.current.get(peerId);
      if (runtime) {
        changed = true;
        if (runtime.connectTimeout) {
          clearTimeout(runtime.connectTimeout);
        }
        try {
          runtime.conn.close();
        } catch {
          // Ignore close errors
        }
        channelsRef.current.delete(peerId);
      }

      if (offlineRuntimeRef.current?.peerId === peerId) {
        changed = true;
        offlineChannelRef.current?.disconnect(true);
        offlineRuntimeRef.current = null;
      }

      if (!changed) return;

      setTransfersSync((prev) =>
        prev.map((item) =>
          item.peerId === peerId && item.direction === 'outgoing' && item.status === 'queued'
            ? { ...item, status: 'cancelled' }
            : item
        )
      );

      syncPeersSnapshot();
    },
    [setTransfersSync, syncPeersSnapshot]
  );

  const cleanupAllConnections = useCallback(() => {
    for (const [, runtime] of channelsRef.current) {
      if (runtime.connectTimeout) {
        clearTimeout(runtime.connectTimeout);
      }
      try {
        runtime.conn.close();
      } catch {
        // Ignore close errors
      }
    }
    channelsRef.current.clear();

    offlineChannelRef.current?.disconnect(true);
    offlineRuntimeRef.current = null;
    setPollingState(INITIAL_POLLING_STATE);
    syncPeersSnapshot();
  }, [syncPeersSnapshot]);

  const waitForBackpressure = useCallback((conn: DataConnection): Promise<void> => {
    const dc = conn.dataChannel;
    if (!dc || dc.readyState !== 'open' || dc.bufferedAmount <= HIGH_WATER_MARK) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        dc.removeEventListener('bufferedamountlow', onLow);
        clearInterval(poll);
        resolve();
      };
      const onLow = () => finish();
      try {
        dc.bufferedAmountLowThreshold = LOW_WATER_MARK;
        dc.addEventListener('bufferedamountlow', onLow);
      } catch {
        // Some browsers disallow setting bufferedAmountLowThreshold after open
      }
      const poll = setInterval(() => {
        if (!conn.open || dc.readyState !== 'open' || dc.bufferedAmount <= LOW_WATER_MARK) {
          finish();
        }
      }, 20);
    });
  }, []);

  const processSendQueueForPeer = useCallback(
    async (targetPeerId: string) => {
      const runtime = channelsRef.current.get(targetPeerId);
      if (!runtime || !runtime.conn.open || runtime.isSending) return;

      const conn = runtime.conn;

      let nextQueued: FileTransferItem | undefined;
      for (let i = transfersRef.current.length - 1; i >= 0; i--) {
        const candidate = transfersRef.current[i];
        if (
          candidate.direction === 'outgoing' &&
          candidate.peerId === targetPeerId &&
          (!candidate.transport || candidate.transport === 'webrtc') &&
          candidate.status === 'queued' &&
          candidate.file
        ) {
          nextQueued = candidate;
          break;
        }
      }

      if (!nextQueued || !nextQueued.file) return;

      runtime.isSending = true;
      const file = nextQueued.file;
      const transferId = nextQueued.id;
      const startedAt = Date.now();
      let lastSampleAt = startedAt;
      let lastSampleBytes = 0;
      let lastUiUpdate = 0;
      let currentSpeedBps = 0;

      updateTransfer(transferId, (item) => ({
        ...item,
        status: 'transferring',
        startedAt,
        transferredBytes: 0,
        progress: 0,
        speedBps: 0,
      }));

      try {
        const startPacket: ControlPacket = {
          type: 'file-start',
          transferId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
        };
        conn.send(startPacket);

        let offset = 0;
        while (offset < file.size) {
          const currentRuntime = channelsRef.current.get(targetPeerId);
          if (!conn.open || !currentRuntime || currentRuntime.conn !== conn) {
            throw new Error(`Koneksi ke ${targetPeerId} terputus saat mengirim file`);
          }
          if (cancelledIdsRef.current.has(transferId)) {
            conn.send({ type: 'file-cancel', transferId } satisfies ControlPacket);
            updateTransfer(transferId, (item) => ({
              ...item,
              status: 'cancelled',
              speedBps: 0,
            }));
            runtime.isSending = false;
            setTimeout(() => processSendQueueForPeer(targetPeerId), 0);
            return;
          }

          await waitForBackpressure(conn);

          const end = Math.min(offset + CHUNK_SIZE, file.size);
          const buffer = await file.slice(offset, end).arrayBuffer();
          conn.send(buffer);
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
            const pct =
              file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
            const totalElapsed = Math.max(1, now - startedAt);
            const avgSpeed = currentSpeedBps || (offset / totalElapsed) * 1000;
            updateTransfer(transferId, (item) => ({
              ...item,
              transferredBytes: offset,
              progress: pct,
              speedBps: avgSpeed,
            }));
          }
        }

        conn.send({ type: 'file-end', transferId } satisfies ControlPacket);
        const finishedAt = Date.now();
        const durationSec = Math.max(0.05, (finishedAt - startedAt) / 1000);
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'completed',
          transferredBytes: file.size,
          progress: 100,
          speedBps: file.size / durationSec,
          completedAt: finishedAt,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal mengirim file';
        updateTransfer(transferId, (item) => ({
          ...item,
          status: 'error',
          speedBps: 0,
          errorMessage: msg,
        }));
      } finally {
        const currentRuntime = channelsRef.current.get(targetPeerId);
        if (currentRuntime && currentRuntime.conn === conn) {
          currentRuntime.isSending = false;
          setTimeout(() => processSendQueueForPeer(targetPeerId), 10);
        }
      }
    },
    [updateTransfer, waitForBackpressure]
  );

  const enqueueBatchForPeer = useCallback(
    (targetPeerId: string) => {
      const runtime = channelsRef.current.get(targetPeerId);
      if (!runtime || !runtime.conn.open) return;

      const itemsToAdd: FileTransferItem[] = [];
      for (const batchItem of batchFilesRef.current) {
        if (!runtime.queuedBatchIds.has(batchItem.id)) {
          runtime.queuedBatchIds.add(batchItem.id);
          itemsToAdd.push({
            id: `${batchItem.id}-${targetPeerId}-${Math.random().toString(36).slice(2, 6)}`,
            batchFileId: batchItem.id,
            peerId: targetPeerId,
            transport: 'webrtc',
            name: batchItem.name,
            size: batchItem.size,
            mimeType: batchItem.mimeType,
            direction: 'outgoing',
            status: 'queued',
            transferredBytes: 0,
            progress: 0,
            speedBps: 0,
            file: batchItem.file,
          });
        }
      }

      if (itemsToAdd.length > 0) {
        setTransfersSync((prev) => [...itemsToAdd.reverse(), ...prev]);
        processSendQueueForPeer(targetPeerId);
      }
    },
    [processSendQueueForPeer, setTransfersSync]
  );

  const handleIncomingDataForPeer = useCallback(
    (senderPeerId: string, rawData: unknown) => {
      const runtime = channelsRef.current.get(senderPeerId);
      if (!runtime) return;

      if (rawData instanceof ArrayBuffer || ArrayBuffer.isView(rawData)) {
        let buffer: ArrayBuffer;
        if (rawData instanceof ArrayBuffer) {
          buffer = rawData;
        } else {
          const copy = new Uint8Array(rawData.byteLength);
          copy.set(new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength));
          buffer = copy.buffer;
        }

        const active = runtime.incoming;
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
          const speed = active.currentSpeedBps || (active.receivedBytes / totalElapsed) * 1000;
          updateTransfer(active.transferId, (item) => ({
            ...item,
            transferredBytes: active.receivedBytes,
            progress: pct,
            speedBps: speed,
          }));
        }
        return;
      }

      if (typeof rawData === 'object' && rawData !== null && 'type' in rawData) {
        const packet = rawData as ControlPacket;

        if (packet.type === 'file-start') {
          const safeName = sanitizeFileName(packet.name);
          const now = Date.now();
          const localItemId = `${packet.transferId}-${senderPeerId}`;

          runtime.incoming = {
            transferId: localItemId,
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

          const newItem: FileTransferItem = {
            id: localItemId,
            peerId: senderPeerId,
            transport: 'webrtc',
            name: safeName,
            size: packet.size,
            mimeType: packet.mimeType || 'application/octet-stream',
            direction: 'incoming',
            status: 'transferring',
            transferredBytes: 0,
            progress: 0,
            speedBps: 0,
            startedAt: now,
          };
          setTransfersSync((prev) => [newItem, ...prev]);
          return;
        }

        if (packet.type === 'file-end') {
          const active = runtime.incoming;
          const expectedLocalId = `${packet.transferId}-${senderPeerId}`;
          if (!active || active.transferId !== expectedLocalId) return;

          const blob = new Blob(active.chunks, {
            type: active.mimeType || 'application/octet-stream',
          });
          const assembledFile = new File([blob], active.name, {
            type: blob.type,
            lastModified: Date.now(),
          });
          const blobUrl = URL.createObjectURL(blob);
          const finishedAt = Date.now();
          const durationSec = Math.max(0.05, (finishedAt - active.startedAt) / 1000);

          updateTransfer(active.transferId, (item) => ({
            ...item,
            status: 'completed',
            transferredBytes: active.size || blob.size,
            progress: 100,
            speedBps: (active.size || blob.size) / durationSec,
            completedAt: finishedAt,
            blobUrl,
            file: assembledFile,
          }));

          runtime.incoming = null;
          return;
        }

        if (packet.type === 'file-cancel') {
          const active = runtime.incoming;
          const expectedLocalId = `${packet.transferId}-${senderPeerId}`;
          if (active && active.transferId === expectedLocalId) {
            updateTransfer(active.transferId, (item) => ({
              ...item,
              status: 'cancelled',
              speedBps: 0,
            }));
            runtime.incoming = null;
          }
          return;
        }

        if (packet.type === 'text-message') {
          setMessages((prev) => [
            {
              id: packet.id,
              peerId: senderPeerId,
              direction: 'incoming',
              title: packet.title,
              text: packet.text,
              url: packet.url,
              timestamp: packet.timestamp,
            },
            ...prev,
          ]);
        }
      }
    },
    [setTransfersSync, updateTransfer]
  );

  const attachConnectionEvents = useCallback(
    (conn: DataConnection, timeoutHandle?: ReturnType<typeof setTimeout>) => {
      const targetPeerId = conn.peer;

      const existing = channelsRef.current.get(targetPeerId);
      if (existing && existing.conn !== conn) {
        if (existing.connectTimeout) clearTimeout(existing.connectTimeout);
        try {
          existing.conn.close();
        } catch {
          // ignore
        }
      }

      const runtime: PeerChannelRuntime = {
        peerId: targetPeerId,
        conn,
        status: conn.open ? 'connected' : 'connecting',
        connectedAt: Date.now(),
        routeType: 'unknown',
        isSending: false,
        incoming: null,
        queuedBatchIds: new Set(),
        connectTimeout: timeoutHandle,
      };

      channelsRef.current.set(targetPeerId, runtime);
      syncPeersSnapshot();

      const onOpen = () => {
        const current = channelsRef.current.get(targetPeerId);
        if (!current || current.conn !== conn) return;

        if (current.connectTimeout) {
          clearTimeout(current.connectTimeout);
          current.connectTimeout = undefined;
        }
        current.status = 'connected';
        current.connectedAt = Date.now();
        setErrorMessage(null);
        syncPeersSnapshot();

        // Detect whether ICE selected direct LAN (host) or WAN (STUN/relay)
        inspectWebRtcRoute(conn).then((route) => {
          const latest = channelsRef.current.get(targetPeerId);
          if (latest && latest.conn === conn && latest.routeType !== route) {
            latest.routeType = route;
            syncPeersSnapshot();
          }
        });

        // Stop offline polling if this peer satisfied the polled hotspot token
        if (offlineChannelRef.current) {
          setPollingState((prev) => {
            if (prev.active && prev.targetToken === targetPeerId) {
              offlineChannelRef.current?.cancelPolling();
              return {
                ...prev,
                active: false,
                phase: 'connected',
                message: `Tersambung ke ${targetPeerId} — pengiriman otomatis dimulai.`,
              };
            }
            return prev;
          });
        }

        setTimeout(() => enqueueBatchForPeer(targetPeerId), 60);
      };

      if (conn.open) {
        onOpen();
      } else {
        conn.on('open', onOpen);
      }

      conn.on('data', (data) => handleIncomingDataForPeer(targetPeerId, data));

      conn.on('close', () => {
        const current = channelsRef.current.get(targetPeerId);
        if (current && current.conn === conn) {
          if (current.connectTimeout) clearTimeout(current.connectTimeout);
          channelsRef.current.delete(targetPeerId);
          setTransfersSync((prev) =>
            prev.map((item) =>
              item.peerId === targetPeerId &&
              item.direction === 'outgoing' &&
              item.status === 'queued'
                ? { ...item, status: 'cancelled' }
                : item
            )
          );
          syncPeersSnapshot();
        }
      });

      conn.on('error', (err) => {
        if (modeRef.current === 'online') {
          setErrorMessage(
            `Gangguan koneksi (${targetPeerId}): ${err?.message || 'DataChannel terputus'}`
          );
        }
        const current = channelsRef.current.get(targetPeerId);
        if (current && current.conn === conn) {
          if (current.connectTimeout) clearTimeout(current.connectTimeout);
          channelsRef.current.delete(targetPeerId);
          syncPeersSnapshot();
        }
      });
    },
    [enqueueBatchForPeer, handleIncomingDataForPeer, setTransfersSync, syncPeersSnapshot]
  );

  const connectToPeer = useCallback(
    (rawTarget: string, silent = false) => {
      const peer = peerRef.current;
      if (!peer || peer.destroyed) {
        if (!silent) setErrorMessage('Jaringan PeerJS belum siap');
        return;
      }
      const targetId = extractTargetPeerId(rawTarget);
      if (!targetId) {
        if (!silent) setErrorMessage('Format ID tujuan tidak valid (contoh: AEGIS-7K9M)');
        return;
      }
      if (targetId === localPeerId) {
        if (!silent) setErrorMessage('Tidak dapat terhubung ke ID perangkat sendiri');
        return;
      }

      const existing = channelsRef.current.get(targetId);
      if (existing && (existing.conn.open || existing.status === 'connecting')) {
        if (!silent) setErrorMessage(null);
        if (existing.conn.open) {
          enqueueBatchForPeer(targetId);
        }
        return;
      }

      if (!silent) setErrorMessage(null);

      const startDataConnection = () => {
        if (peer.destroyed) return;
        const conn = peer.connect(targetId, {
          reliable: true,
          serialization: 'binary',
        });

        const timeoutHandle = setTimeout(() => {
          const current = channelsRef.current.get(targetId);
          if (current && current.conn === conn && !conn.open) {
            closePeerChannel(targetId);
            if (!silent) {
              setErrorMessage(
                `Waktu koneksi ke ${targetId} habis. Pastikan perangkat tujuan aktif & online.`
              );
            }
          }
        }, 15000);

        attachConnectionEvents(conn, timeoutHandle);
      };

      if (peer.disconnected) {
        if (silent) return;
        let settled = false;
        const waitTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          syncPeersSnapshot();
          setErrorMessage('Server signaling belum terhubung. Periksa koneksi jaringan.');
        }, 6000);

        peer.once('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(waitTimer);
          startDataConnection();
        });

        try {
          peer.reconnect();
        } catch {
          clearTimeout(waitTimer);
          syncPeersSnapshot();
          setErrorMessage('Gagal menyambungkan kembali ke server signaling.');
        }
        return;
      }

      startDataConnection();
    },
    [
      attachConnectionEvents,
      closePeerChannel,
      enqueueBatchForPeer,
      localPeerId,
      syncPeersSnapshot,
    ]
  );

  // Sync peerState cleanly when user switches between Online and Offline modes
  useEffect(() => {
    setErrorMessage(null);
    syncPeersSnapshot();
  }, [operationalMode, syncPeersSnapshot]);

  // Initialize PeerJS lifecycle with StrictMode-safe delay & backoff reconnect
  useEffect(() => {
    let active = true;
    let peer: Peer | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempts = 0;

    if (modeRef.current === 'online') {
      setPeerState('initializing');
    } else {
      setPeerState('ready');
    }
    setErrorMessage(null);

    const scheduleReconnect = () => {
      if (!active || !peer || peer.destroyed) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (reconnectAttempts >= 5) return;

      const delay = Math.min(15000, 1500 * Math.pow(2, reconnectAttempts));
      reconnectAttempts += 1;

      reconnectTimer = setTimeout(() => {
        if (!active || !peer || peer.destroyed) return;
        try {
          if (peer.disconnected) {
            peer.reconnect();
          }
        } catch {
          // ignore
        }
      }, delay);
    };

    const handleWindowOnline = () => {
      reconnectAttempts = 0;
      if (active && peer && !peer.destroyed && peer.disconnected) {
        try {
          peer.reconnect();
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('online', handleWindowOnline);

    const initTimer = setTimeout(() => {
      if (!active) return;

      peer = new Peer(localPeerId, {
        config: {
          iceServers: ICE_SERVERS,
          iceTransportPolicy: 'all', // Allows ICE to prioritize direct host/LAN candidates first
        },
        debug: 0,
      });
      peerRef.current = peer;

      peer.on('open', () => {
        if (!active) return;
        reconnectAttempts = 0;
        syncPeersSnapshot();
        setErrorMessage(null);

        if (initialAutoTarget && !autoTargetHandledRef.current) {
          const parsed = extractTargetPeerId(initialAutoTarget);
          if (parsed && parsed !== localPeerId) {
            autoTargetHandledRef.current = true;
            setTimeout(() => connectToPeer(parsed), 250);
          }
        }
      });

      peer.on('connection', (conn) => {
        if (!active) return;
        attachConnectionEvents(conn);
      });

      peer.on('disconnected', () => {
        if (!active) return;
        if (channelsRef.current.size === 0 && !offlineRuntimeRef.current) {
          setPeerState(modeRef.current === 'offline' ? 'ready' : 'disconnected');
        }
        scheduleReconnect();
      });

      peer.on('error', (err) => {
        if (!active) return;
        const errType = (err as { type?: string }).type || '';
        const msg = err?.message || '';

        if (errType === 'unavailable-id') {
          peer?.destroy();
          setLocalPeerId(generateAegisId());
          return;
        }

        if (errType === 'peer-unavailable') {
          for (const [pid, rt] of channelsRef.current) {
            if (rt.status === 'connecting') {
              if (rt.connectTimeout) clearTimeout(rt.connectTimeout);
              channelsRef.current.delete(pid);
            }
          }
          syncPeersSnapshot();
          if (modeRef.current === 'online') {
            setErrorMessage('Perangkat tujuan tidak ditemukan atau sedang offline.');
          }
          return;
        }

        const isTransientSignalingError =
          errType === 'network' ||
          errType === 'socket-error' ||
          errType === 'socket-closed' ||
          errType === 'server-error' ||
          errType === 'disconnected' ||
          msg.toLowerCase().includes('lost connection to server');

        if (isTransientSignalingError) {
          if (channelsRef.current.size === 0 && !offlineRuntimeRef.current) {
            setPeerState(modeRef.current === 'offline' ? 'ready' : 'disconnected');
          }
          scheduleReconnect();
          if (modeRef.current === 'online' && reconnectAttempts >= 5) {
            setErrorMessage(
              'Koneksi ke server signaling terputus. Beralih ke Mode Tanpa Internet (Hotspot/LAN) atau periksa koneksi.'
            );
          }
          return;
        }

        if (modeRef.current === 'online') {
          setErrorMessage(msg || 'Gagal terhubung ke server signaling WebRTC');
          if (channelsRef.current.size === 0) {
            setPeerState('error');
          }
        }
      });
    }, 80);

    return () => {
      active = false;
      clearTimeout(initTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleWindowOnline);
      cleanupAllConnections();
      if (peer && !peer.destroyed) {
        peer.destroy();
      }
      peerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localPeerId]);

  const connectOfflineHotspot = useCallback(
    (payload: HotspotQRPayload) => {
      const channel = offlineChannelRef.current;
      if (!channel) return;

      const targetToken = payload.localEndpoint.roomToken;
      setErrorMessage(null);

      channel.startPollingConnect({
        payload,
        localPeerId,
        intervalMs: DEFAULT_POLL_INTERVAL_MS,
        maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
        onEachAttempt: (attempt) => {
          // If WebRTC LAN channel already connected to this peer, stop polling immediately
          const existingWebRtc = channelsRef.current.get(targetToken);
          if (existingWebRtc && existingWebRtc.conn.open) {
            return true;
          }

          // Every 4th tick (every 2s), opportunistically try WebRTC host/LAN handshake if signaling is open
          if (
            (attempt === 1 || attempt % 4 === 0) &&
            peerRef.current &&
            !peerRef.current.destroyed &&
            !peerRef.current.disconnected &&
            targetToken !== localPeerId
          ) {
            connectToPeer(targetToken, true);
          }
          return false;
        },
      });
    },
    [connectToPeer, localPeerId]
  );

  const cancelOfflinePolling = useCallback(() => {
    offlineChannelRef.current?.cancelPolling();
    setPollingState((prev) =>
      prev.active
        ? { ...prev, active: false, phase: 'cancelled', message: 'Polling dihentikan.' }
        : prev
    );
  }, []);

  const toggleNativeLocalHost = useCallback(async (profile: HotspotProfile) => {
    if (nativeHostStatus.active) {
      await stopNativeLocalHost();
      setNativeHostStatus({ active: false, message: 'Server lokal native dihentikan.' });
      return;
    }
    const res = await startNativeLocalHost({
      port: profile.port,
      roomToken: profile.roomToken,
    });
    if (res.started) {
      setNativeHostStatus({
        active: true,
        message: `Server hotspot native aktif di ${res.ip}:${res.port}`,
      });
    } else {
      setNativeHostStatus({
        active: false,
        message: res.reason,
      });
    }
  }, [nativeHostStatus.active]);

  const regeneratePeerId = useCallback(() => {
    cleanupAllConnections();
    setLocalPeerId(generateAegisId());
  }, [cleanupAllConnections]);

  const disconnectPeer = useCallback(
    (targetPeerId?: string) => {
      if (targetPeerId) {
        closePeerChannel(targetPeerId);
      } else {
        cleanupAllConnections();
      }
    },
    [cleanupAllConnections, closePeerChannel]
  );

  // Add files to persistent pre-staged broadcast batch & push automatically to all connected channels
  const queueFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const now = Date.now();
      const newBatchItems: BatchFileItem[] = files.map((file, idx) => ({
        id: `batch-${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        file,
        addedAt: now,
      }));

      setBatchFilesSync((prev) => [...prev, ...newBatchItems]);

      for (const [peerId, runtime] of channelsRef.current) {
        if (runtime.conn.open) {
          enqueueBatchForPeer(peerId);
        }
      }
      if (offlineRuntimeRef.current && offlineChannelRef.current?.isOpen()) {
        enqueueBatchForOfflineChannel();
      }
    },
    [enqueueBatchForOfflineChannel, enqueueBatchForPeer, setBatchFilesSync]
  );

  const removeBatchFile = useCallback(
    (batchFileId: string) => {
      setBatchFilesSync((prev) => prev.filter((item) => item.id !== batchFileId));
      setTransfersSync((prev) =>
        prev.map((t) => {
          if (
            t.batchFileId === batchFileId &&
            (t.status === 'queued' || t.status === 'transferring')
          ) {
            cancelledIdsRef.current.add(t.id);
            return t.status === 'queued' ? { ...t, status: 'cancelled' } : t;
          }
          return t;
        })
      );
    },
    [setBatchFilesSync, setTransfersSync]
  );

  const clearBatch = useCallback(() => {
    const activeIds = new Set(batchFilesRef.current.map((b) => b.id));
    setBatchFilesSync(() => []);
    setTransfersSync((prev) =>
      prev.map((t) => {
        if (
          t.batchFileId &&
          activeIds.has(t.batchFileId) &&
          (t.status === 'queued' || t.status === 'transferring')
        ) {
          cancelledIdsRef.current.add(t.id);
          return t.status === 'queued' ? { ...t, status: 'cancelled' } : t;
        }
        return t;
      })
    );
  }, [setBatchFilesSync, setTransfersSync]);

  const resendBatchToAll = useCallback(() => {
    if (batchFilesRef.current.length === 0) return;
    for (const [peerId, runtime] of channelsRef.current) {
      if (runtime.conn.open) {
        runtime.queuedBatchIds.clear();
        enqueueBatchForPeer(peerId);
      }
    }
    if (offlineRuntimeRef.current && offlineChannelRef.current?.isOpen()) {
      offlineRuntimeRef.current.queuedBatchIds.clear();
      enqueueBatchForOfflineChannel();
    }
  }, [enqueueBatchForOfflineChannel, enqueueBatchForPeer]);

  const cancelTransfer = useCallback(
    (id: string) => {
      cancelledIdsRef.current.add(id);
      updateTransfer(id, (item) =>
        item.status === 'queued' ? { ...item, status: 'cancelled' } : item
      );
    },
    [updateTransfer]
  );

  const clearCompleted = useCallback(() => {
    setTransfersSync((prev) => {
      prev.forEach((item) => {
        if (
          item.blobUrl &&
          (item.status === 'completed' || item.status === 'cancelled' || item.status === 'error')
        ) {
          URL.revokeObjectURL(item.blobUrl);
        }
      });
      return prev.filter((item) => item.status === 'queued' || item.status === 'transferring');
    });
  }, [setTransfersSync]);

  const sendTextMessage = useCallback(
    (payload: { title?: string; text: string; url?: string }) => {
      const openWebRtc = Array.from(channelsRef.current.values()).filter(
        (rt) => rt.conn.open
      );
      const offlineOpen = Boolean(
        offlineRuntimeRef.current && offlineChannelRef.current?.isOpen()
      );
      const totalRecipients = openWebRtc.length + (offlineOpen ? 1 : 0);
      if (totalRecipients === 0) return false;

      const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const timestamp = Date.now();

      for (const rt of openWebRtc) {
        rt.conn.send({
          type: 'text-message',
          id: msgId,
          title: payload.title,
          text: payload.text,
          url: payload.url,
          timestamp,
        } satisfies ControlPacket);
      }

      if (offlineOpen && offlineChannelRef.current) {
        offlineChannelRef.current.sendText({
          id: msgId,
          title: payload.title,
          text: payload.text,
          url: payload.url,
          timestamp,
        });
      }

      const singlePeer =
        openWebRtc.length === 1
          ? openWebRtc[0].peerId
          : offlineRuntimeRef.current?.peerId;

      setMessages((prev) => [
        {
          id: msgId,
          peerId:
            totalRecipients === 1 ? singlePeer : `${totalRecipients} Perangkat`,
          direction: 'outgoing',
          title: payload.title,
          text: payload.text,
          url: payload.url,
          timestamp,
        },
        ...prev,
      ]);

      return true;
    },
    []
  );

  useEffect(() => {
    return () => {
      transfersRef.current.forEach((item) => {
        if (item.blobUrl) URL.revokeObjectURL(item.blobUrl);
      });
    };
  }, []);

  return {
    runtimeEnv,
    localPeerId,
    peerState,
    remotePeerId,
    connectedPeers,
    batchFiles,
    errorMessage,
    transfers,
    messages,
    pollingState,
    nativeHostStatus,
    connectToPeer,
    connectOfflineHotspot,
    cancelOfflinePolling,
    toggleNativeLocalHost,
    disconnectPeer,
    regeneratePeerId,
    queueFiles,
    removeBatchFile,
    clearBatch,
    resendBatchToAll,
    cancelTransfer,
    clearCompleted,
    sendTextMessage,
    clearError: () => setErrorMessage(null),
  };
}
