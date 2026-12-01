import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { DataConnection } from 'peerjs';
import {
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

export function usePeerTransfer(initialAutoTarget?: string | null) {
  const [localPeerId, setLocalPeerId] = useState<string>(() => generateAegisId());
  const [peerState, setPeerState] = useState<PeerLifecycleState>('initializing');
  const [remotePeerId, setRemotePeerId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [messages, setMessages] = useState<SharedMessageItem[]>([]);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const isSendingRef = useRef<boolean>(false);
  const cancelledIdsRef = useRef<Set<string>>(new Set());
  const incomingRef = useRef<IncomingTransferBuffer | null>(null);
  const transfersRef = useRef<FileTransferItem[]>([]);
  const autoTargetHandledRef = useRef<boolean>(false);
  const connectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  transfersRef.current = transfers;

  const updateTransfer = useCallback(
    (id: string, updater: (item: FileTransferItem) => FileTransferItem) => {
      setTransfers((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
    },
    []
  );

  const cleanupConnection = useCallback(() => {
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (connRef.current) {
      try {
        connRef.current.close();
      } catch {
        // Ignore close errors
      }
      connRef.current = null;
    }
    incomingRef.current = null;
    isSendingRef.current = false;
  }, []);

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

  const processSendQueue = useCallback(async () => {
    const conn = connRef.current;
    if (!conn || !conn.open || isSendingRef.current) return;

    const nextQueued = transfersRef.current.find(
      (t) => t.direction === 'outgoing' && t.status === 'queued' && t.file
    );
    if (!nextQueued || !nextQueued.file) return;

    isSendingRef.current = true;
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
        if (!conn.open || connRef.current !== conn) {
          throw new Error('Koneksi terputus saat mengirim file');
        }
        if (cancelledIdsRef.current.has(transferId)) {
          conn.send({ type: 'file-cancel', transferId } satisfies ControlPacket);
          updateTransfer(transferId, (item) => ({
            ...item,
            status: 'cancelled',
            speedBps: 0,
          }));
          isSendingRef.current = false;
          setTimeout(() => processSendQueue(), 0);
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
          const pct = file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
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
      isSendingRef.current = false;
      setTimeout(() => processSendQueue(), 10);
    }
  }, [updateTransfer, waitForBackpressure]);

  const handleIncomingData = useCallback(
    (rawData: unknown) => {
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

        const active = incomingRef.current;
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
          incomingRef.current = {
            transferId: packet.transferId,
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
            id: packet.transferId,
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
          setTransfers((prev) => [newItem, ...prev]);
          return;
        }

        if (packet.type === 'file-end') {
          const active = incomingRef.current;
          if (!active || active.transferId !== packet.transferId) return;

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

          incomingRef.current = null;
          return;
        }

        if (packet.type === 'file-cancel') {
          const active = incomingRef.current;
          if (active && active.transferId === packet.transferId) {
            updateTransfer(packet.transferId, (item) => ({
              ...item,
              status: 'cancelled',
              speedBps: 0,
            }));
            incomingRef.current = null;
          }
          return;
        }

        if (packet.type === 'text-message') {
          setMessages((prev) => [
            {
              id: packet.id,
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
    [updateTransfer]
  );

  const attachConnectionEvents = useCallback(
    (conn: DataConnection) => {
      if (connRef.current && connRef.current !== conn) {
        try {
          connRef.current.close();
        } catch {
          // ignore
        }
      }
      connRef.current = conn;

      const onOpen = () => {
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        setRemotePeerId(conn.peer);
        setPeerState('connected');
        setErrorMessage(null);
        setTimeout(() => processSendQueue(), 50);
      };

      if (conn.open) {
        onOpen();
      } else {
        conn.on('open', onOpen);
      }

      conn.on('data', handleIncomingData);

      conn.on('close', () => {
        if (connRef.current === conn) {
          connRef.current = null;
          incomingRef.current = null;
          isSendingRef.current = false;
          setRemotePeerId(null);
          setPeerState(peerRef.current && !peerRef.current.destroyed ? 'ready' : 'disconnected');
        }
      });

      conn.on('error', (err) => {
        setErrorMessage(err?.message || 'Koneksi DataChannel mengalami gangguan');
        if (connRef.current === conn) {
          connRef.current = null;
          setRemotePeerId(null);
          setPeerState(peerRef.current && !peerRef.current.destroyed ? 'ready' : 'error');
        }
      });
    },
    [handleIncomingData, processSendQueue]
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

      cleanupConnection();
      setErrorMessage(null);
      setPeerState('connecting');
      setRemotePeerId(targetId);

      const startDataConnection = () => {
        if (peer.destroyed) return;
        const conn = peer.connect(targetId, {
          reliable: true,
          serialization: 'binary',
        });

        connectTimeoutRef.current = setTimeout(() => {
          if (connRef.current === conn && !conn.open) {
            cleanupConnection();
            setRemotePeerId(null);
            setPeerState(peer.disconnected ? 'disconnected' : 'ready');
            setErrorMessage(
              `Waktu koneksi ke ${targetId} habis. Pastikan perangkat tujuan aktif & online.`
            );
          }
        }, 15000);

        attachConnectionEvents(conn);
      };

      if (peer.disconnected) {
        let settled = false;
        const waitTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          setRemotePeerId(null);
          setPeerState('disconnected');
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
          setRemotePeerId(null);
          setPeerState('disconnected');
          setErrorMessage('Gagal menyambungkan kembali ke server signaling.');
        }
        return;
      }

      startDataConnection();
    },
    [attachConnectionEvents, cleanupConnection, localPeerId]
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

    // Defer Peer creation slightly so React StrictMode cleanup cancels duplicate handshake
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
        setPeerState((prev) => (prev === 'connected' ? 'connected' : 'ready'));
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
        if (!connRef.current?.open) {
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
          if (connectTimeoutRef.current) {
            clearTimeout(connectTimeoutRef.current);
            connectTimeoutRef.current = null;
          }
          connRef.current = null;
          setRemotePeerId(null);
          setPeerState('ready');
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
          if (!connRef.current?.open) {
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
        if (!connRef.current?.open) {
          setPeerState('error');
        }
      });
    }, 80);

    return () => {
      active = false;
      clearTimeout(initTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleWindowOnline);
      cleanupConnection();
      if (peer && !peer.destroyed) {
        peer.destroy();
      }
      peerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localPeerId]);

  const regeneratePeerId = useCallback(() => {
    cleanupConnection();
    setRemotePeerId(null);
    setLocalPeerId(generateAegisId());
  }, [cleanupConnection]);

  const disconnectPeer = useCallback(() => {
    cleanupConnection();
    setRemotePeerId(null);
    setPeerState(peerRef.current && !peerRef.current.destroyed ? 'ready' : 'disconnected');
  }, [cleanupConnection]);

  const queueFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const newItems: FileTransferItem[] = files.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        direction: 'outgoing',
        status: 'queued',
        transferredBytes: 0,
        progress: 0,
        speedBps: 0,
        file,
      }));
      setTransfers((prev) => [...newItems.reverse(), ...prev]);
      setTimeout(() => processSendQueue(), 30);
    },
    [processSendQueue]
  );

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
    setTransfers((prev) => {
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
  }, []);

  const sendTextMessage = useCallback(
    (payload: { title?: string; text: string; url?: string }) => {
      const conn = connRef.current;
      const item: SharedMessageItem = {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        direction: 'outgoing',
        title: payload.title,
        text: payload.text,
        url: payload.url,
        timestamp: Date.now(),
      };
      if (conn && conn.open) {
        conn.send({
          type: 'text-message',
          id: item.id,
          title: item.title,
          text: item.text,
          url: item.url,
          timestamp: item.timestamp,
        } satisfies ControlPacket);
        setMessages((prev) => [item, ...prev]);
        return true;
      }
      return false;
    },
    []
  );

  // Trigger send queue whenever connection becomes active
  useEffect(() => {
    if (peerState === 'connected') {
      processSendQueue();
    }
  }, [peerState, processSendQueue]);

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
    errorMessage,
    transfers,
    messages,
    connectToPeer,
    disconnectPeer,
    regeneratePeerId,
    queueFiles,
    cancelTransfer,
    clearCompleted,
    sendTextMessage,
    clearError: () => setErrorMessage(null),
  };
}
