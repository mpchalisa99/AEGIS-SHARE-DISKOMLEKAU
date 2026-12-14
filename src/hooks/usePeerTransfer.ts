import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import {
  BatchFileItem,
  ConnectedPeerInfo,
  FileTransferItem,
  HotspotProfile,
  HotspotQRPayload,
  LocalSessionQRPayload,
  OfflinePollingState,
  PeerLifecycleState,
  SessionRole,
  SharedMessageItem,
} from '../types/p2p';
import {
  buildDefaultDeviceName,
  generateAegisId,
  sanitizeFileName,
} from '../utils/formatters';
import {
  AegisWifiMaster,
  convertNativeFileSrc,
  fileToNativeShareUri,
  isCapacitorNativePlatform,
} from '../services/aegisWifiMasterPlugin';
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_POLL_MAX_ATTEMPTS,
  LocalBrowserSessionBus,
  LocalOfflineTransferChannel,
  buildLocalSessionQRPayload,
  detectLocalIpAddress,
  detectRuntimeEnvironment,
  loadHotspotProfile,
  localSessionToHotspotPayload,
  saveHotspotProfile,
} from '../services/localOfflineTransferService';

interface BusPeerRuntime {
  peerId: string;
  name: string;
  endpoint?: string;
  connectedAt: number;
  isSending: boolean;
  queuedBatchIds: Set<string>;
}

interface WsPeerRuntime {
  peerId: string;
  endpoint: string;
  transport: 'local-ws' | 'capacitor-master';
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

function base64ToBlob(base64Data: string, mimeType: string): Blob {
  const cleaned = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
  const binary = atob(cleaned);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

export function usePeerTransfer() {
  const runtimeEnv = useMemo(() => detectRuntimeEnvironment(), []);
  const isCapacitorNative = useMemo(() => isCapacitorNativePlatform(), []);

  const [localPeerId, setLocalPeerId] = useState<string>(() => generateAegisId());
  const [masterName, setMasterName] = useState<string>(() =>
    buildDefaultDeviceName('UNIT')
  );
  const [hotspotProfile, setHotspotProfile] = useState<HotspotProfile>(() =>
    loadHotspotProfile()
  );
  const [localHint, setLocalHint] = useState<string>(
    () => `${hotspotProfile.ip}:${hotspotProfile.port}`
  );

  const [sessionRole, setSessionRole] = useState<SessionRole>('idle');
  const [peerState, setPeerState] = useState<PeerLifecycleState>('ready');
  const [remotePeerId, setRemotePeerId] = useState<string | null>(null);
  const [connectedPeers, setConnectedPeers] = useState<ConnectedPeerInfo[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [batchFiles, setBatchFiles] = useState<BatchFileItem[]>([]);
  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [messages, setMessages] = useState<SharedMessageItem[]>([]);
  const [pollingState, setPollingState] = useState<OfflinePollingState>(
    INITIAL_POLLING_STATE
  );
  const [isBusyAction, setIsBusyAction] = useState(false);

  const busPeersRef = useRef<Map<string, BusPeerRuntime>>(new Map());
  const nativePeersRef = useRef<Map<string, ConnectedPeerInfo>>(new Map());
  const wsRuntimeRef = useRef<WsPeerRuntime | null>(null);
  const busRef = useRef<LocalBrowserSessionBus | null>(null);
  const wsChannelRef = useRef<LocalOfflineTransferChannel | null>(null);
  const nativeListenersRef = useRef<PluginListenerHandle[]>([]);
  const nativeBroadcastQueuedRef = useRef<Set<string>>(new Set());

  const cancelledIdsRef = useRef<Set<string>>(new Set());
  const batchFilesRef = useRef<BatchFileItem[]>([]);
  const transfersRef = useRef<FileTransferItem[]>([]);
  const sessionRoleRef = useRef<SessionRole>('idle');
  sessionRoleRef.current = sessionRole;

  // Keep masterName default synced with localPeerId suffix
  useEffect(() => {
    setMasterName((prev) =>
      prev.startsWith('DISKOMLEKAU-') ? buildDefaultDeviceName(localPeerId) : prev
    );
    setHotspotProfile((prev) => {
      if (prev.roomToken === localPeerId) return prev;
      const updated = { ...prev, roomToken: localPeerId };
      saveHotspotProfile(updated);
      return updated;
    });
  }, [localPeerId]);

  // Detect private LAN IP quietly without any internet STUN calls
  useEffect(() => {
    let active = true;
    detectLocalIpAddress().then((res) => {
      if (!active) return;
      if (res.detected && res.ip) {
        setHotspotProfile((prev) => {
          const next = {
            ...prev,
            ip: res.ip,
            ssid: res.ssid || prev.ssid,
          };
          saveHotspotProfile(next);
          return next;
        });
        setLocalHint(`${res.ip}:${hotspotProfile.port}`);
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      setTransfersSync((prev) =>
        prev.map((item) => (item.id === id ? updater(item) : item))
      );
    },
    [setTransfersSync]
  );

  const syncPeersSnapshot = useCallback(() => {
    const merged = new Map<string, ConnectedPeerInfo>();

    for (const [pid, peer] of nativePeersRef.current) {
      merged.set(pid, peer);
    }

    for (const [pid, busPeer] of busPeersRef.current) {
      if (!merged.has(pid)) {
        merged.set(pid, {
          peerId: busPeer.peerId,
          name: busPeer.name,
          status: 'connected',
          connectedAt: busPeer.connectedAt,
          transport: 'local-bus',
          routeType: 'local-bus',
          endpoint: busPeer.endpoint,
        });
      }
    }

    const wsRt = wsRuntimeRef.current;
    if (wsRt && !merged.has(wsRt.peerId)) {
      merged.set(wsRt.peerId, {
        peerId: wsRt.peerId,
        status: 'connected',
        connectedAt: wsRt.connectedAt,
        transport: wsRt.transport,
        routeType:
          wsRt.transport === 'capacitor-master'
            ? 'capacitor-native'
            : 'hotspot-ws',
        endpoint: wsRt.endpoint,
      });
    }

    const list = Array.from(merged.values()).sort(
      (a, b) => a.connectedAt - b.connectedAt
    );
    setConnectedPeers(list);

    const open = list.filter((p) => p.status === 'connected');
    if (open.length > 0) {
      setRemotePeerId(open[open.length - 1].peerId);
      setPeerState('connected');
    } else {
      setRemotePeerId(null);
      setPeerState('ready');
    }
  }, []);

  const clearNativeListeners = useCallback(async () => {
    const handles = nativeListenersRef.current.splice(0);
    for (const h of handles) {
      try {
        await h.remove();
      } catch {
        // ignore cleanup error
      }
    }
  }, []);

  // =========================================================================
  // 1-TO-MANY CHUNKED STREAMING FOR BROWSER / PWA LOCAL BUS
  // =========================================================================

  const processBusSendQueueForPeer = useCallback(
    async (targetPeerId: string) => {
      const runtime = busPeersRef.current.get(targetPeerId);
      const bus = busRef.current;
      if (!runtime || !bus || runtime.isSending) return;

      let nextQueued: FileTransferItem | undefined;
      for (let i = transfersRef.current.length - 1; i >= 0; i--) {
        const candidate = transfersRef.current[i];
        if (
          candidate.direction === 'outgoing' &&
          candidate.peerId === targetPeerId &&
          candidate.transport === 'local-bus' &&
          candidate.status === 'queued' &&
          candidate.file
        ) {
          nextQueued = candidate;
          break;
        }
      }

      if (!nextQueued || !nextQueued.file) return;

      runtime.isSending = true;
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
        const { speedBps } = await bus.sendFileToClient({
          targetClientId: targetPeerId,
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
            errorMessage:
              err instanceof Error ? err.message : 'Gagal mengirim via sesi lokal',
          }));
        }
      } finally {
        const latest = busPeersRef.current.get(targetPeerId);
        if (latest) {
          latest.isSending = false;
          setTimeout(() => processBusSendQueueForPeer(targetPeerId), 10);
        }
      }
    },
    [updateTransfer]
  );

  const enqueueBatchForBusPeer = useCallback(
    (targetPeerId: string) => {
      const runtime = busPeersRef.current.get(targetPeerId);
      if (!runtime) return;

      const itemsToAdd: FileTransferItem[] = [];
      for (const batchItem of batchFilesRef.current) {
        if (!runtime.queuedBatchIds.has(batchItem.id)) {
          runtime.queuedBatchIds.add(batchItem.id);
          itemsToAdd.push({
            id: `${batchItem.id}-bus-${targetPeerId}-${Math.random().toString(36).slice(2, 6)}`,
            batchFileId: batchItem.id,
            peerId: targetPeerId,
            transport: 'local-bus',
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
        processBusSendQueueForPeer(targetPeerId);
      }
    },
    [processBusSendQueueForPeer, setTransfersSync]
  );

  // =========================================================================
  // CAPACITOR NATIVE BROADCAST (broadcastFileToClients)
  // =========================================================================

  const broadcastBatchViaCapacitorMaster = useCallback(
    async (items: BatchFileItem[]) => {
      if (!isCapacitorNative || sessionRoleRef.current !== 'master') return;
      if (nativePeersRef.current.size === 0 || items.length === 0) return;

      for (const batchItem of items) {
        if (nativeBroadcastQueuedRef.current.has(batchItem.id)) continue;
        nativeBroadcastQueuedRef.current.add(batchItem.id);

        const transferId = `cap-${batchItem.id}-${Math.random().toString(36).slice(2, 6)}`;
        const startedAt = Date.now();
        const clientCount = nativePeersRef.current.size;

        const newItem: FileTransferItem = {
          id: transferId,
          batchFileId: batchItem.id,
          peerId: `${clientCount} Client`,
          transport: 'capacitor-master',
          name: batchItem.name,
          size: batchItem.size,
          mimeType: batchItem.mimeType,
          direction: 'outgoing',
          status: 'transferring',
          transferredBytes: 0,
          progress: 5,
          speedBps: 0,
          startedAt,
          file: batchItem.file,
        };
        setTransfersSync((prev) => [newItem, ...prev]);

        try {
          const fileUri = await fileToNativeShareUri(batchItem.file);
          const result = await AegisWifiMaster.broadcastFileToClients({
            fileUri,
            fileName: batchItem.name,
            mimeType: batchItem.mimeType,
            size: batchItem.size,
          });

          if (result?.queued) {
            const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
            updateTransfer(transferId, (item) => ({
              ...item,
              status: 'completed',
              transferredBytes: batchItem.size,
              progress: 100,
              speedBps: batchItem.size / elapsedSec,
              completedAt: Date.now(),
            }));
          } else {
            updateTransfer(transferId, (item) => ({
              ...item,
              status: 'error',
              speedBps: 0,
              errorMessage: 'Plugin AegisWifiMaster menolak antrean broadcast',
            }));
          }
        } catch (err) {
          updateTransfer(transferId, (item) => ({
            ...item,
            status: 'error',
            speedBps: 0,
            errorMessage:
              err instanceof Error
                ? err.message
                : 'Gagal broadcast file via AegisWifiMaster',
          }));
        }
      }
    },
    [isCapacitorNative, setTransfersSync, updateTransfer]
  );

  // =========================================================================
  // LOCAL WEBSOCKET CHANNEL (LAN GATEWAY FALLBACK)
  // =========================================================================

  const processWsSendQueue = useCallback(async () => {
    const rt = wsRuntimeRef.current;
    const channel = wsChannelRef.current;
    if (!rt || !channel || !channel.isOpen() || rt.isSending) return;

    let nextQueued: FileTransferItem | undefined;
    for (let i = transfersRef.current.length - 1; i >= 0; i--) {
      const candidate = transfersRef.current[i];
      if (
        candidate.direction === 'outgoing' &&
        candidate.peerId === rt.peerId &&
        candidate.transport === 'local-ws' &&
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
          errorMessage:
            err instanceof Error ? err.message : 'Gagal mengirim via Wi-Fi LAN',
        }));
      }
    } finally {
      if (wsRuntimeRef.current === rt) {
        rt.isSending = false;
        setTimeout(() => processWsSendQueue(), 10);
      }
    }
  }, [updateTransfer]);

  const enqueueBatchForWsChannel = useCallback(() => {
    const rt = wsRuntimeRef.current;
    const channel = wsChannelRef.current;
    if (!rt || !channel || !channel.isOpen()) return;

    const itemsToAdd: FileTransferItem[] = [];
    for (const batchItem of batchFilesRef.current) {
      if (!rt.queuedBatchIds.has(batchItem.id)) {
        rt.queuedBatchIds.add(batchItem.id);
        itemsToAdd.push({
          id: `${batchItem.id}-ws-${rt.peerId}-${Math.random().toString(36).slice(2, 6)}`,
          batchFileId: batchItem.id,
          peerId: rt.peerId,
          transport: 'local-ws',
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
      processWsSendQueue();
    }
  }, [processWsSendQueue, setTransfersSync]);

  // Initialize LocalBrowserSessionBus and LocalOfflineTransferChannel once
  useEffect(() => {
    const bus = new LocalBrowserSessionBus({
      onPeerConnected: ({ peerId, name, endpoint }) => {
        busPeersRef.current.set(peerId, {
          peerId,
          name,
          endpoint,
          connectedAt: Date.now(),
          isSending: false,
          queuedBatchIds: new Set(),
        });
        setErrorMessage(null);
        // Stop WS polling if local bus already connected
        wsChannelRef.current?.cancelPolling();
        setPollingState((prev) =>
          prev.active
            ? {
                ...prev,
                active: false,
                phase: 'connected',
                message: `Tersambung ke ${name || peerId} melalui sesi lokal.`,
              }
            : prev
        );
        syncPeersSnapshot();
        if (sessionRoleRef.current === 'master') {
          setTimeout(() => enqueueBatchForBusPeer(peerId), 40);
        }
      },
      onPeerDisconnected: (peerId) => {
        if (busPeersRef.current.delete(peerId)) {
          setTransfersSync((prev) =>
            prev.map((item) =>
              item.peerId === peerId &&
              item.transport === 'local-bus' &&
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
          transport: 'local-bus',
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
      onIncomingFileProgress: ({
        transferId,
        receivedBytes,
        progress,
        speedBps,
      }) => {
        updateTransfer(transferId, (item) => ({
          ...item,
          transferredBytes: receivedBytes,
          progress,
          speedBps,
        }));
      },
      onIncomingFileComplete: ({
        transferId,
        blobUrl,
        file,
        size,
        speedBps,
      }) => {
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

    const wsChannel = new LocalOfflineTransferChannel({
      onPollingUpdate: (state) => setPollingState(state),
      onConnected: ({ peerId, endpoint, transport }) => {
        wsRuntimeRef.current = {
          peerId,
          endpoint,
          transport,
          connectedAt: Date.now(),
          isSending: false,
          queuedBatchIds: new Set(),
        };
        setErrorMessage(null);
        syncPeersSnapshot();
        setTimeout(() => enqueueBatchForWsChannel(), 50);
      },
      onDisconnected: (peerId) => {
        if (wsRuntimeRef.current?.peerId === peerId) {
          wsRuntimeRef.current = null;
          setTransfersSync((prev) =>
            prev.map((item) =>
              item.peerId === peerId &&
              item.transport === 'local-ws' &&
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
          transport: 'local-ws',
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
      onIncomingFileProgress: ({
        transferId,
        receivedBytes,
        progress,
        speedBps,
      }) => {
        updateTransfer(transferId, (item) => ({
          ...item,
          transferredBytes: receivedBytes,
          progress,
          speedBps,
        }));
      },
      onIncomingFileComplete: ({
        transferId,
        blobUrl,
        file,
        size,
        speedBps,
      }) => {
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

    busRef.current = bus;
    wsChannelRef.current = wsChannel;

    return () => {
      bus.destroy();
      wsChannel.disconnect(true);
      busRef.current = null;
      wsChannelRef.current = null;
      clearNativeListeners();
    };
  }, [
    clearNativeListeners,
    enqueueBatchForBusPeer,
    enqueueBatchForWsChannel,
    setTransfersSync,
    syncPeersSnapshot,
    updateTransfer,
  ]);

  // =========================================================================
  // 1-KLIK WI-FI MASTER (KIRIM KE SEMUA)
  // =========================================================================

  const startWifiMaster = useCallback(async () => {
    setErrorMessage(null);
    setIsBusyAction(true);

    try {
      await clearNativeListeners();
      nativePeersRef.current.clear();
      nativeBroadcastQueuedRef.current.clear();
      busPeersRef.current.clear();
      wsRuntimeRef.current = null;
      wsChannelRef.current?.disconnect(true);

      setSessionRole('master');
      sessionRoleRef.current = 'master';

      // Always keep Browser/PWA Local Bus active as fallback/companion
      busRef.current?.startMaster({
        sessionId: localPeerId,
        masterName,
        localHint,
      });

      if (isCapacitorNative) {
        const connectedHandle = await AegisWifiMaster.addListener(
          'peerConnected',
          (ev) => {
            const pid = ev.peerId || ev.endpointId || `CLIENT-${Date.now()}`;
            nativePeersRef.current.set(pid, {
              peerId: pid,
              name: ev.name || pid,
              status: 'connected',
              connectedAt: Date.now(),
              transport: 'capacitor-master',
              routeType: 'capacitor-native',
              endpoint: ev.endpointId,
            });
            syncPeersSnapshot();
            setStatusNotice(
              `Penerima ${ev.name || pid} terhubung (${nativePeersRef.current.size} perangkat).`
            );
            if (batchFilesRef.current.length > 0) {
              broadcastBatchViaCapacitorMaster(batchFilesRef.current);
            }
          }
        );

        const disconnectedHandle = await AegisWifiMaster.addListener(
          'peerDisconnected',
          (ev) => {
            if (nativePeersRef.current.delete(ev.peerId)) {
              syncPeersSnapshot();
              setStatusNotice(`Penerima ${ev.peerId} terputus.`);
            }
          }
        );

        nativeListenersRef.current.push(connectedHandle, disconnectedHandle);

        const res = await AegisWifiMaster.startMasterMode({
          name: masterName,
          sessionId: localPeerId,
        });

        if (res?.sessionId) setLocalPeerId(res.sessionId);
        if (res?.localHint || (res?.ip && res?.port)) {
          const hint = res.localHint || `${res.ip}:${res.port}`;
          setLocalHint(hint);
        }
        if (res?.ssid || res?.ip) {
          setHotspotProfile((prev) => {
            const next: HotspotProfile = {
              ...prev,
              ssid: res.ssid || prev.ssid,
              ip: res.ip || prev.ip,
              port: res.port || prev.port,
              roomToken: res.sessionId || prev.roomToken,
            };
            saveHotspotProfile(next);
            return next;
          });
        }

        setStatusNotice(
          `Wi-Fi Master "${masterName}" aktif via APK Native. Siap menerima banyak client.`
        );
      } else {
        setStatusNotice(
          `Wi-Fi Master "${masterName}" aktif (Mode Lokal/LAN Tanpa Internet). Siap menerima banyak penerima.`
        );
      }

      syncPeersSnapshot();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Gagal mengaktifkan mode Wi-Fi Master'
      );
      setSessionRole('idle');
    } finally {
      setIsBusyAction(false);
    }
  }, [
    broadcastBatchViaCapacitorMaster,
    clearNativeListeners,
    isCapacitorNative,
    localHint,
    localPeerId,
    masterName,
    syncPeersSnapshot,
  ]);

  // =========================================================================
  // 1-KLIK GABUNG & TERIMA (CLIENT)
  // =========================================================================

  const joinWifiMaster = useCallback(
    async (targetSession?: LocalSessionQRPayload) => {
      setErrorMessage(null);
      setIsBusyAction(true);

      try {
        await clearNativeListeners();
        nativePeersRef.current.clear();
        busPeersRef.current.clear();
        wsChannelRef.current?.disconnect(true);
        wsRuntimeRef.current = null;

        setSessionRole('client');
        sessionRoleRef.current = 'client';

        // Connect immediately on Browser/PWA Local Bus (0ms local discovery)
        busRef.current?.joinMaster({
          clientId: localPeerId,
          clientName: masterName,
          targetSessionId: targetSession?.sessionId,
        });

        if (isCapacitorNative) {
          const progressHandle = await AegisWifiMaster.addListener(
            'transferProgress',
            (ev) => {
              const transferId =
                ev.transferId ||
                `cap-rx-${ev.fileName}-${ev.peerId || 'master'}`;
              const existing = transfersRef.current.find(
                (t) => t.id === transferId
              );
              const total = ev.totalBytes || 0;
              const transferred =
                ev.transferredBytes ??
                Math.round(((ev.progress || 0) / 100) * total);

              if (!existing) {
                const newItem: FileTransferItem = {
                  id: transferId,
                  peerId: ev.peerId || targetSession?.sessionId || 'MASTER',
                  transport: 'capacitor-master',
                  name: sanitizeFileName(ev.fileName || 'file_diterima'),
                  size: total,
                  mimeType: 'application/octet-stream',
                  direction: 'incoming',
                  status: 'transferring',
                  transferredBytes: transferred,
                  progress: Math.min(100, Math.round(ev.progress || 0)),
                  speedBps: ev.speedBps || 0,
                  startedAt: Date.now(),
                };
                setTransfersSync((prev) => [newItem, ...prev]);
              } else {
                updateTransfer(transferId, (item) => ({
                  ...item,
                  status: 'transferring',
                  size: total || item.size,
                  transferredBytes: transferred,
                  progress: Math.min(100, Math.round(ev.progress || 0)),
                  speedBps: ev.speedBps ?? item.speedBps,
                }));
              }
            }
          );

          const receivedHandle = await AegisWifiMaster.addListener(
            'fileReceived',
            (ev) => {
              const safeName = sanitizeFileName(ev.fileName || 'file_diterima');
              const transferId =
                ev.transferId || `cap-rx-${safeName}-${ev.peerId || 'master'}`;

              let blobUrl: string | undefined;
              let assembledFile: File | undefined;
              let finalSize = ev.size || 0;

              if (ev.base64Data) {
                const blob = base64ToBlob(
                  ev.base64Data,
                  ev.mimeType || 'application/octet-stream'
                );
                finalSize = finalSize || blob.size;
                assembledFile = new File([blob], safeName, {
                  type: blob.type,
                  lastModified: Date.now(),
                });
                blobUrl = URL.createObjectURL(blob);
              } else if (ev.fileUri) {
                blobUrl = convertNativeFileSrc(ev.fileUri);
              }

              const existing = transfersRef.current.find(
                (t) => t.id === transferId
              );
              if (existing) {
                updateTransfer(transferId, (item) => ({
                  ...item,
                  status: 'completed',
                  size: finalSize || item.size,
                  transferredBytes: finalSize || item.size,
                  progress: 100,
                  completedAt: Date.now(),
                  blobUrl: blobUrl || item.blobUrl,
                  file: assembledFile || item.file,
                }));
              } else {
                const completedItem: FileTransferItem = {
                  id: transferId,
                  peerId: ev.peerId || targetSession?.sessionId || 'MASTER',
                  transport: 'capacitor-master',
                  name: safeName,
                  size: finalSize,
                  mimeType: ev.mimeType || 'application/octet-stream',
                  direction: 'incoming',
                  status: 'completed',
                  transferredBytes: finalSize,
                  progress: 100,
                  speedBps: 0,
                  startedAt: Date.now(),
                  completedAt: Date.now(),
                  blobUrl,
                  file: assembledFile,
                };
                setTransfersSync((prev) => [completedItem, ...prev]);
              }
            }
          );

          nativeListenersRef.current.push(progressHandle, receivedHandle);

          const res = await AegisWifiMaster.joinMasterMode({
            name: masterName,
            sessionId: targetSession?.sessionId,
            masterName: targetSession?.masterName,
            endpointId: targetSession?.endpointId,
            localHint: targetSession?.localHint,
          });

          if (res?.connected) {
            const masterKey =
              res.masterId ||
              targetSession?.sessionId ||
              res.endpointId ||
              'WIFI-MASTER';
            nativePeersRef.current.set(masterKey, {
              peerId: masterKey,
              name: res.masterName || targetSession?.masterName || masterKey,
              status: 'connected',
              connectedAt: Date.now(),
              transport: 'capacitor-master',
              routeType: 'capacitor-native',
              endpoint: res.endpointId || targetSession?.localHint,
            });
            setStatusNotice(
              `Terhubung ke Master "${res.masterName || masterKey}" via APK Native. Siap menerima file.`
            );
          } else {
            setStatusNotice(
              'Mode Penerima aktif. Menunggu Wi-Fi Master ditemukan...'
            );
          }
        } else {
          // Non-APK Browser/PWA local/LAN fallback:
          // If targetSession carries LAN IP:port (and current page permits ws:// or localHint),
          // also start polling local WebSocket gateway in parallel with BroadcastChannel Bus
          if (targetSession) {
            const hotspotPayload = localSessionToHotspotPayload(targetSession);
            wsChannelRef.current?.startPollingConnect({
              payload: hotspotPayload,
              localPeerId,
              intervalMs: DEFAULT_POLL_INTERVAL_MS,
              maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
              onEachAttempt: () => busPeersRef.current.size > 0,
            });
            setStatusNotice(
              `Menyambung sesi lokal "${targetSession.masterName}" (${targetSession.sessionId})...`
            );
          } else {
            setStatusNotice(
              'Mode Penerima Lokal aktif (Browser/PWA). Mencari sesi Wi-Fi Master lokal...'
            );
          }
        }

        syncPeersSnapshot();
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Gagal bergabung ke sesi Wi-Fi Master'
        );
      } finally {
        setIsBusyAction(false);
      }
    },
    [
      clearNativeListeners,
      isCapacitorNative,
      localPeerId,
      masterName,
      setTransfersSync,
      syncPeersSnapshot,
      updateTransfer,
    ]
  );

  // =========================================================================
  // STOP / DISCONNECT CONTROLS
  // =========================================================================

  const stopSession = useCallback(async () => {
    const prevRole = sessionRoleRef.current;
    setSessionRole('idle');
    sessionRoleRef.current = 'idle';

    busRef.current?.stop();
    wsChannelRef.current?.disconnect(true);
    busPeersRef.current.clear();
    nativePeersRef.current.clear();
    nativeBroadcastQueuedRef.current.clear();
    wsRuntimeRef.current = null;
    setPollingState(INITIAL_POLLING_STATE);
    await clearNativeListeners();

    if (isCapacitorNative) {
      try {
        if (prevRole === 'master' && AegisWifiMaster.stopMasterMode) {
          await AegisWifiMaster.stopMasterMode();
        } else if (prevRole === 'client' && AegisWifiMaster.leaveMasterMode) {
          await AegisWifiMaster.leaveMasterMode();
        }
      } catch {
        // Ignore optional stop errors
      }
    }

    setStatusNotice(null);
    syncPeersSnapshot();
  }, [clearNativeListeners, isCapacitorNative, syncPeersSnapshot]);

  const disconnectPeer = useCallback(
    (targetPeerId?: string) => {
      if (!targetPeerId) {
        stopSession();
        return;
      }

      let changed = false;
      if (nativePeersRef.current.delete(targetPeerId)) {
        changed = true;
      }
      if (busPeersRef.current.delete(targetPeerId)) {
        changed = true;
      }
      if (wsRuntimeRef.current?.peerId === targetPeerId) {
        wsChannelRef.current?.disconnect(true);
        wsRuntimeRef.current = null;
        changed = true;
      }

      if (!changed) return;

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
    },
    [setTransfersSync, stopSession, syncPeersSnapshot]
  );

  const connectViaLocalSessionQR = useCallback(
    (session: LocalSessionQRPayload) => {
      return joinWifiMaster(session);
    },
    [joinWifiMaster]
  );

  const connectOfflineHotspot = useCallback(
    (payload: HotspotQRPayload) => {
      const channel = wsChannelRef.current;
      if (!channel) return;
      setErrorMessage(null);
      setSessionRole('client');
      sessionRoleRef.current = 'client';

      busRef.current?.joinMaster({
        clientId: localPeerId,
        clientName: masterName,
        targetSessionId: payload.localEndpoint.roomToken,
      });

      channel.startPollingConnect({
        payload,
        localPeerId,
        intervalMs: DEFAULT_POLL_INTERVAL_MS,
        maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
        onEachAttempt: () => busPeersRef.current.size > 0,
      });
    },
    [localPeerId, masterName]
  );

  const cancelOfflinePolling = useCallback(() => {
    wsChannelRef.current?.cancelPolling();
    setPollingState((prev) =>
      prev.active
        ? {
            ...prev,
            active: false,
            phase: 'cancelled',
            message: 'Polling dihentikan.',
          }
        : prev
    );
  }, []);

  const regeneratePeerId = useCallback(() => {
    stopSession();
    setLocalPeerId(generateAegisId());
  }, [stopSession]);

  const updateHotspotProfile = useCallback((next: HotspotProfile) => {
    setHotspotProfile(next);
    saveHotspotProfile(next);
    setLocalHint(`${next.ip}:${next.port}`);
  }, []);

  // Build pure 100% offline Local Session QR Payload (no internet URLs)
  const localSessionPayload = useMemo(
    () =>
      buildLocalSessionQRPayload({
        sessionId: localPeerId,
        masterName,
        localHint,
        endpointId: localPeerId,
        profile: hotspotProfile,
        stagedFiles: batchFiles,
      }),
    [batchFiles, hotspotProfile, localHint, localPeerId, masterName]
  );

  // Queue files and auto-broadcast to all connected clients (1-to-many)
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

      // Push immediately to Browser/PWA Local Bus clients
      for (const peerId of busPeersRef.current.keys()) {
        enqueueBatchForBusPeer(peerId);
      }

      // Push immediately to Local WS channel if connected
      if (wsRuntimeRef.current && wsChannelRef.current?.isOpen()) {
        enqueueBatchForWsChannel();
      }

      // Push immediately to Capacitor AegisWifiMaster clients if Master active
      if (
        isCapacitorNative &&
        sessionRoleRef.current === 'master' &&
        nativePeersRef.current.size > 0
      ) {
        broadcastBatchViaCapacitorMaster(newBatchItems);
      }
    },
    [
      broadcastBatchViaCapacitorMaster,
      enqueueBatchForBusPeer,
      enqueueBatchForWsChannel,
      isCapacitorNative,
      setBatchFilesSync,
    ]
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

    for (const [peerId, rt] of busPeersRef.current) {
      rt.queuedBatchIds.clear();
      enqueueBatchForBusPeer(peerId);
    }

    if (wsRuntimeRef.current && wsChannelRef.current?.isOpen()) {
      wsRuntimeRef.current.queuedBatchIds.clear();
      enqueueBatchForWsChannel();
    }

    if (
      isCapacitorNative &&
      sessionRoleRef.current === 'master' &&
      nativePeersRef.current.size > 0
    ) {
      nativeBroadcastQueuedRef.current.clear();
      broadcastBatchViaCapacitorMaster(batchFilesRef.current);
    }
  }, [
    broadcastBatchViaCapacitorMaster,
    enqueueBatchForBusPeer,
    enqueueBatchForWsChannel,
    isCapacitorNative,
  ]);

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
          item.blobUrl.startsWith('blob:') &&
          (item.status === 'completed' ||
            item.status === 'cancelled' ||
            item.status === 'error')
        ) {
          URL.revokeObjectURL(item.blobUrl);
        }
      });
      return prev.filter(
        (item) => item.status === 'queued' || item.status === 'transferring'
      );
    });
  }, [setTransfersSync]);

  const sendTextMessage = useCallback(
    (payload: { title?: string; text: string; url?: string }) => {
      const totalRecipients =
        busPeersRef.current.size +
        (wsRuntimeRef.current && wsChannelRef.current?.isOpen() ? 1 : 0);
      if (totalRecipients === 0) return false;

      const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const timestamp = Date.now();

      if (busPeersRef.current.size > 0) {
        busRef.current?.sendText({ id: msgId, ...payload, timestamp });
      }
      if (wsRuntimeRef.current && wsChannelRef.current?.isOpen()) {
        wsChannelRef.current.sendText({ id: msgId, ...payload, timestamp });
      }

      const firstPeer = Array.from(busPeersRef.current.keys())[0] || wsRuntimeRef.current?.peerId;

      setMessages((prev) => [
        {
          id: msgId,
          peerId:
            totalRecipients === 1 ? firstPeer : `${totalRecipients} Perangkat`,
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
        if (item.blobUrl && item.blobUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.blobUrl);
        }
      });
    };
  }, []);

  return {
    runtimeEnv,
    isCapacitorNative,
    localPeerId,
    masterName,
    setMasterName,
    localHint,
    hotspotProfile,
    updateHotspotProfile,
    localSessionPayload,
    sessionRole,
    peerState,
    remotePeerId,
    connectedPeers,
    batchFiles,
    errorMessage,
    statusNotice,
    transfers,
    messages,
    pollingState,
    isBusyAction,
    startWifiMaster,
    joinWifiMaster,
    stopSession,
    connectViaLocalSessionQR,
    connectOfflineHotspot,
    cancelOfflinePolling,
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
    clearNotice: () => setStatusNotice(null),
  };
}
