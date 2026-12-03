import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { DataConnection } from 'peerjs';
import {
  BatchFileItem,
  ConnectedPeerInfo,
  FileTransferItem,
  PeerLifecycleState,
  SharedMessageItem,
} from '../types/p2p';
import {
  extractTargetPeerId,
  generateAegisId,
  sanitizeFileName,
} from '../utils/formatters';

const CHUNK_SIZE = 64 * 1024; // 64 KB chunks
const HIGH_WATER_MARK = 512 * 1024; // 512 KB backpressure limit
const LOW_WATER_MARK = 128 * 1024; // 128 KB resume threshold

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
  isSending: boolean;
  incoming: IncomingTransferBuffer | null;
  queuedBatchIds: Set<string>;
  connectTimeout?: ReturnType<typeof setTimeout>;
}

export function usePeerTransfer(initialAutoTarget?: string | null) {
  const [localPeerId, setLocalPeerId] = useState<string>(() => generateAegisId());
  const [peerState, setPeerState] = useState<PeerLifecycleState>('initializing');
  const [remotePeerId, setRemotePeerId] = useState<string | null>(null);
  const [connectedPeers, setConnectedPeers] = useState<ConnectedPeerInfo[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [batchFiles, setBatchFiles] = useState<BatchFileItem[]>([]);
  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [messages, setMessages] = useState<SharedMessageItem[]>([]);

  const peerRef = useRef<Peer | null>(null);
  const channelsRef = useRef<Map<string, PeerChannelRuntime>>(new Map());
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
    const list: ConnectedPeerInfo[] = Array.from(channelsRef.current.values())
      .map((ch) => ({
        peerId: ch.peerId,
        status: ch.status,
        connectedAt: ch.connectedAt,
      }))
      .sort((a, b) => a.connectedAt - b.connectedAt);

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
      const p = peerRef.current;
      if (p && !p.destroyed) {
        setPeerState(p.disconnected ? 'disconnected' : 'ready');
      } else {
        setPeerState('disconnected');
      }
    }
  }, []);

  const closePeerChannel = useCallback(
    (peerId: string) => {
      const runtime = channelsRef.current.get(peerId);
      if (!runtime) return;

      if (runtime.connectTimeout) {
        clearTimeout(runtime.connectTimeout);
      }
      try {
        runtime.conn.close();
      } catch {
        // Ignore close errors
      }
      channelsRef.current.delete(peerId);

      // Mark any queued transfers for this disconnected peer as cancelled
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
      }, 25);
    });
  }, []);

  const processSendQueueForPeer = useCallback(
    async (targetPeerId: string) => {
      const runtime = channelsRef.current.get(targetPeerId);
      if (!runtime || !runtime.conn.open || runtime.isSending) return;

      const conn = runtime.conn;

      // Pick oldest queued item for this peer (stored newest-first, so search from end)
      let nextQueued: FileTransferItem | undefined;
      for (let i = transfersRef.current.length - 1; i >= 0; i--) {
        const candidate = transfersRef.current[i];
        if (
          candidate.direction === 'outgoing' &&
          candidate.peerId === targetPeerId &&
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
          if (sampleElapsed >= 350) {
            currentSpeedBps = ((offset - lastSampleBytes) / sampleElapsed) * 1000;
            lastSampleAt = now;
            lastSampleBytes = offset;
          }

          if (now - lastUiUpdate >= 75 || offset >= file.size) {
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

      // Binary chunk handling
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
        if (sampleElapsed >= 350) {
          active.currentSpeedBps =
            ((active.receivedBytes - active.lastSampleBytes) / sampleElapsed) * 1000;
          active.lastSampleAt = now;
          active.lastSampleBytes = active.receivedBytes;
        }

        if (now - active.lastUiUpdate >= 75 || active.receivedBytes >= active.size) {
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

      // Control packet handling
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

      // Close previous connection ONLY if it belongs to the exact same peerId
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

        // Automatically push all queued batch files to this newly connected phone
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
        setErrorMessage(
          `Gangguan koneksi (${targetPeerId}): ${err?.message || 'DataChannel terputus'}`
        );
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
    (rawTarget: string) => {
      const peer = peerRef.current;
      if (!peer || peer.destroyed) {
        setErrorMessage('Jaringan PeerJS belum siap');
        return;
      }
      const targetId = extractTargetPeerId(rawTarget);
      if (!targetId) {
        setErrorMessage('Format ID tujuan tidak valid (contoh: AEGIS-7K9M)');
        return;
      }
      if (targetId === localPeerId) {
        setErrorMessage('Tidak dapat terhubung ke ID perangkat sendiri');
        return;
      }

      // If already connected to this exact peer, keep it alive and sync any new batch files
      const existing = channelsRef.current.get(targetId);
      if (existing && (existing.conn.open || existing.status === 'connecting')) {
        setErrorMessage(null);
        if (existing.conn.open) {
          enqueueBatchForPeer(targetId);
        }
        return;
      }

      setErrorMessage(null);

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
            setErrorMessage(
              `Waktu koneksi ke ${targetId} habis. Pastikan perangkat tujuan aktif & online.`
            );
          }
        }, 15000);

        attachConnectionEvents(conn, timeoutHandle);
      };

      if (peer.disconnected) {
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

  // Initialize PeerJS lifecycle with StrictMode-safe mount delay & backoff reconnect
  useEffect(() => {
    let active = true;
    let peer: Peer | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempts = 0;

    setPeerState('initializing');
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
          // Ignore reconnect errors while offline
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
        config: { iceServers: ICE_SERVERS },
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
        if (channelsRef.current.size === 0) {
          setPeerState('disconnected');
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
          // Clean up any pending connecting channel that failed peer-unavailable
          for (const [pid, rt] of channelsRef.current) {
            if (rt.status === 'connecting') {
              if (rt.connectTimeout) clearTimeout(rt.connectTimeout);
              channelsRef.current.delete(pid);
            }
          }
          syncPeersSnapshot();
          setErrorMessage('Perangkat tujuan tidak ditemukan atau sedang offline.');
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
          if (channelsRef.current.size === 0) {
            setPeerState('disconnected');
          }
          scheduleReconnect();
          if (reconnectAttempts >= 5) {
            setErrorMessage(
              'Koneksi ke server signaling terputus. Periksa internet atau muat ulang halaman.'
            );
          }
          return;
        }

        setErrorMessage(msg || 'Gagal terhubung ke server signaling WebRTC');
        if (channelsRef.current.size === 0) {
          setPeerState('error');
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

  // Add files to the persistent broadcast batch AND queue them for all currently connected peers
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

      // Enqueue to all connected peers immediately
      for (const [peerId, runtime] of channelsRef.current) {
        if (runtime.conn.open) {
          enqueueBatchForPeer(peerId);
        }
      }
    },
    [enqueueBatchForPeer, setBatchFilesSync]
  );

  const removeBatchFile = useCallback(
    (batchFileId: string) => {
      setBatchFilesSync((prev) => prev.filter((item) => item.id !== batchFileId));
      // Cancel any queued (not yet started) transfers for this batch item
      setTransfersSync((prev) =>
        prev.map((t) => {
          if (t.batchFileId === batchFileId && (t.status === 'queued' || t.status === 'transferring')) {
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
  }, [enqueueBatchForPeer]);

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
      const openChannels = Array.from(channelsRef.current.values()).filter(
        (rt) => rt.conn.open
      );
      if (openChannels.length === 0) return false;

      const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const timestamp = Date.now();

      for (const rt of openChannels) {
        rt.conn.send({
          type: 'text-message',
          id: msgId,
          title: payload.title,
          text: payload.text,
          url: payload.url,
          timestamp,
        } satisfies ControlPacket);
      }

      setMessages((prev) => [
        {
          id: msgId,
          peerId:
            openChannels.length === 1
              ? openChannels[0].peerId
              : `${openChannels.length} Perangkat`,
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

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      transfersRef.current.forEach((item) => {
        if (item.blobUrl) URL.revokeObjectURL(item.blobUrl);
      });
    };
  }, []);

  return {
    localPeerId,
    peerState,
    remotePeerId,
    connectedPeers,
    batchFiles,
    errorMessage,
    transfers,
    messages,
    connectToPeer,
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
