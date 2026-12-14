import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Globe,
  Link2,
  QrCode,
  Radio,
  ScanLine,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AegisShieldEmblem,
  ApkFolderIcon,
  HudFrame,
  TniAuEmblem,
} from './components/TacticalEmblems';
import { QRCodeCard } from './components/QRCodeCard';
import { QRScannerPanel } from './components/QRScannerPanel';
import { TransferWorkspace } from './components/TransferWorkspace';
import { ShareApkModal } from './components/ShareApkModal';
import { PWAInstallButton } from './components/PWAInstallModal';
import { HotspotPairingPanel, HotspotSubTab } from './components/HotspotPairingPanel';
import { ModeSelector } from './components/ModeSelector';
import { usePeerTransfer } from './hooks/usePeerTransfer';
import { useOnlineStatus } from './hooks/usePWAInstall';
import {
  getRuntimeLabel,
  parseHotspotFromEncodedParam,
} from './services/localOfflineTransferService';
import {
  ConnectedPeerInfo,
  HotspotQRPayload,
  OperationalMode,
} from './types/p2p';
import { buildPairingUrl } from './utils/formatters';

type MobileTab = 'qr' | 'scan' | 'transfer' | 'network';
type DesktopOnlineTab = 'my-qr' | 'scanner';

interface ShareTargetMeta {
  title?: string;
  text?: string;
  url?: string;
  files?: Array<{
    key: string;
    name: string;
    type: string;
    size: number;
  }>;
}

function getRouteLabel(peer: ConnectedPeerInfo): string {
  if (peer.status !== 'connected') return 'Menghubungkan';
  switch (peer.routeType) {
    case 'lan':
      return 'LAN Lokal';
    case 'hotspot-ws':
      return 'Hotspot';
    case 'capacitor-native':
      return 'APK Native';
    case 'wan':
      return 'Internet';
    default:
      return peer.transport === 'webrtc' ? 'P2P' : 'Lokal';
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return {
        targetId: null as string | null,
        autoConnect: false,
        shareTarget: false,
        mode: null as OperationalMode | null,
        hotspotPayload: null as HotspotQRPayload | null,
        sharedText: null as { title?: string; text: string; url?: string } | null,
      };
    }

    const params = new URLSearchParams(window.location.search);
    const targetId =
      params.get('targetId') ||
      params.get('target') ||
      params.get('peerId') ||
      params.get('connect');
    const autoConnect = params.get('autoConnect') === 'true' || Boolean(targetId);
    const shareTarget = params.get('share_target') === '1';

    const rawMode = params.get('mode')?.toLowerCase();
    const mode: OperationalMode | null =
      rawMode === 'offline' ? 'offline' : rawMode === 'online' ? 'online' : null;

    const encodedHotspot = params.get('hotspot');
    const hotspotPayload = encodedHotspot
      ? parseHotspotFromEncodedParam(encodedHotspot)
      : null;

    const title = params.get('title') || undefined;
    const text = params.get('text') || '';
    const url = params.get('url') || undefined;
    const combinedText = [title, text, url].filter(Boolean).join(' ').trim();

    return {
      targetId: targetId ? targetId.trim().toUpperCase() : null,
      autoConnect,
      shareTarget,
      mode,
      hotspotPayload,
      sharedText: combinedText
        ? { title, text: text || url || title || '', url }
        : null,
    };
  }, []);

  const [operationalMode, setOperationalMode] = useState<OperationalMode>(() =>
    initialParams.hotspotPayload || initialParams.mode === 'offline'
      ? 'offline'
      : 'online'
  );
  const [desktopOnlineTab, setDesktopOnlineTab] =
    useState<DesktopOnlineTab>('my-qr');
  const [desktopOfflineTab, setDesktopOfflineTab] = useState<HotspotSubTab>(() =>
    initialParams.hotspotPayload ? 'rx' : 'tx'
  );
  const [mobileTab, setMobileTab] = useState<MobileTab>(() => {
    if (initialParams.hotspotPayload) return 'scan';
    if (initialParams.shareTarget || initialParams.sharedText) return 'transfer';
    return 'qr';
  });
  const [detectedHotspot, setDetectedHotspot] =
    useState<HotspotQRPayload | null>(initialParams.hotspotPayload);
  const [isApkModalOpen, setIsApkModalOpen] = useState(false);
  const [sharedNotice, setSharedNotice] = useState<string | null>(null);
  const [copiedQuickLink, setCopiedQuickLink] = useState(false);
  const [pendingSharedText, setPendingSharedText] = useState<{
    title?: string;
    text: string;
    url?: string;
  } | null>(initialParams.sharedText);

  const {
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
    clearError,
  } = usePeerTransfer(
    operationalMode,
    initialParams.autoConnect ? initialParams.targetId : null
  );

  // Trigger offline auto-retry polling once if launched via ?hotspot=<encoded>
  const initialHotspotHandledRef = useRef(false);
  useEffect(() => {
    if (initialHotspotHandledRef.current || !initialParams.hotspotPayload) return;
    initialHotspotHandledRef.current = true;
    connectOfflineHotspot(initialParams.hotspotPayload);
    if (window.history.replaceState) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [initialParams.hotspotPayload, connectOfflineHotspot]);

  // Read Web Share Target files stored by Service Worker (/sw.js)
  useEffect(() => {
    if (!initialParams.shareTarget || typeof caches === 'undefined') return;

    let active = true;
    (async () => {
      try {
        const cache = await caches.open('aegis-share-target-v1');
        const metaRes = await cache.match('/__shared_meta.json');
        if (!metaRes) return;
        const meta = (await metaRes.json()) as ShareTargetMeta;

        const restoredFiles: File[] = [];
        if (Array.isArray(meta.files)) {
          for (const entry of meta.files) {
            const fileRes = await cache.match(entry.key);
            if (fileRes) {
              const blob = await fileRes.blob();
              restoredFiles.push(
                new File([blob], entry.name || 'shared-file', {
                  type: entry.type || blob.type || 'application/octet-stream',
                })
              );
              await cache.delete(entry.key);
            }
          }
        }
        await cache.delete('/__shared_meta.json');

        if (!active) return;

        if (restoredFiles.length > 0) {
          queueFiles(restoredFiles);
          setMobileTab('transfer');
          setSharedNotice(
            `${restoredFiles.length} file dari aplikasi lain siap dikirim otomatis saat terhubung.`
          );
        } else if (meta.text || meta.url || meta.title) {
          setPendingSharedText({
            title: meta.title || undefined,
            text: meta.text || meta.url || meta.title || '',
            url: meta.url || undefined,
          });
          setMobileTab('transfer');
          setSharedNotice(
            'Tautan/teks dari aplikasi lain siap diteruskan ke perangkat tujuan.'
          );
        }

        if (window.history.replaceState) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      } catch {
        // Ignore share target cache read errors
      }
    })();

    return () => {
      active = false;
    };
  }, [initialParams.shareTarget, queueFiles]);

  // Automatically forward pending shared text once connected
  useEffect(() => {
    if (peerState === 'connected' && pendingSharedText) {
      const sent = sendTextMessage(pendingSharedText);
      if (sent) {
        setPendingSharedText(null);
        setSharedNotice('Tautan/teks lintas aplikasi berhasil diteruskan.');
        setTimeout(() => setSharedNotice(null), 3000);
      }
    }
  }, [peerState, pendingSharedText, sendTextMessage]);

  const lastAutoSwitchedIncomingIdRef = useRef<string | null>(null);

  // Switch mobile tab to Transfer automatically when a new incoming transfer starts
  useEffect(() => {
    const incomingActive = transfers.find(
      (t) => t.direction === 'incoming' && t.status === 'transferring'
    );
    if (
      incomingActive &&
      lastAutoSwitchedIncomingIdRef.current !== incomingActive.id
    ) {
      lastAutoSwitchedIncomingIdRef.current = incomingActive.id;
      setMobileTab('transfer');
    }
  }, [transfers]);

  const handleModeChange = useCallback(
    (nextMode: OperationalMode) => {
      setOperationalMode(nextMode);
      clearError();
      if (nextMode === 'online' && pollingState.active) {
        cancelOfflinePolling();
      }
    },
    [cancelOfflinePolling, clearError, pollingState.active]
  );

  // Route Hotspot QR detected inside the Online scanner seamlessly into Offline RX
  const handleHotspotQrDetected = useCallback(
    (payload: HotspotQRPayload) => {
      clearError();
      setOperationalMode('offline');
      setDetectedHotspot(payload);
      setDesktopOfflineTab('rx');
      setMobileTab('scan');
      connectOfflineHotspot(payload);
    },
    [clearError, connectOfflineHotspot]
  );

  const activeTransferCount = transfers.filter(
    (t) => t.status === 'transferring' || t.status === 'queued'
  ).length;

  const activeConnectedPeers = connectedPeers.filter(
    (p) => p.status === 'connected'
  );

  const runtimeLabel = useMemo(() => getRuntimeLabel(runtimeEnv), [runtimeEnv]);

  const statusConfig = useMemo(() => {
    if (activeConnectedPeers.length > 0 || peerState === 'connected') {
      const count = activeConnectedPeers.length;
      const primaryPeer = activeConnectedPeers[0]?.peerId || remotePeerId;
      return {
        label:
          count > 1
            ? `Terhubung · ${count} Perangkat`
            : `Terhubung · ${primaryPeer || 'Lokal'}`,
        shortLabel: count > 1 ? `${count} HP Aktif` : primaryPeer || 'Terhubung',
        tone: 'emerald' as const,
        badgeClass: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300',
      };
    }

    if (operationalMode === 'offline') {
      if (pollingState.active) {
        return {
          label: `Polling Lokal ${pollingState.attempt}/${pollingState.maxAttempts}`,
          shortLabel: `Polling ${pollingState.attempt}/${pollingState.maxAttempts}`,
          tone: 'gold' as const,
          badgeClass: 'border-amber-500/45 bg-amber-500/15 text-amber-300',
        };
      }
      return {
        label: nativeHostStatus.active
          ? 'Offline LAN · Host Aktif'
          : 'Offline LAN · Siaga',
        shortLabel: nativeHostStatus.active ? 'Host Aktif' : 'Offline Siaga',
        tone: 'emerald' as const,
        badgeClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
      };
    }

    switch (peerState) {
      case 'connecting':
        return {
          label: `Menghubungkan ke ${remotePeerId || '...'}`,
          shortLabel: 'Menghubungkan',
          tone: 'gold' as const,
          badgeClass: 'border-amber-500/45 bg-amber-500/15 text-amber-300',
        };
      case 'ready':
        return {
          label: `Siap P2P · ${localPeerId}`,
          shortLabel: 'Siap P2P',
          tone: 'emerald' as const,
          badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        };
      case 'error':
      case 'disconnected':
        return {
          label: 'Signaling Terputus',
          shortLabel: 'Terputus',
          tone: 'red' as const,
          badgeClass: 'border-red-500/45 bg-red-500/15 text-red-300',
        };
      default:
        return {
          label: 'Menyiapkan WebRTC...',
          shortLabel: 'Inisialisasi',
          tone: 'slate' as const,
          badgeClass: 'border-slate-700 bg-slate-800/80 text-slate-300',
        };
    }
  }, [
    activeConnectedPeers,
    localPeerId,
    nativeHostStatus.active,
    operationalMode,
    peerState,
    pollingState.active,
    pollingState.attempt,
    pollingState.maxAttempts,
    remotePeerId,
  ]);

  const handleCopyAutoLink = async () => {
    try {
      await navigator.clipboard.writeText(buildPairingUrl(localPeerId));
      setCopiedQuickLink(true);
      setTimeout(() => setCopiedQuickLink(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const showOfflineWarning = !isOnline && operationalMode === 'online';
  const showErrorBanner = Boolean(errorMessage && operationalMode === 'online');

  return (
    <div className="h-[100dvh] w-full flex flex-col overflow-hidden hud-grid-bg text-slate-100">
      {/* HEADER TACTICAL BAR */}
      <header className="h-12 lg:h-16 px-3 sm:px-5 border-b border-slate-800/90 bg-[#070B14]/95 backdrop-blur-md flex items-center justify-between gap-3 shrink-0 z-30">
        {/* Identity Lockup: TNI AU left | AEGIS-SHARE / DISKOMLEKAU | Lightning Shield right */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <TniAuEmblem className="w-8 h-8 lg:w-10 lg:h-10 shrink-0" />
          <div className="min-w-0">
            <h1 className="font-display text-lg sm:text-xl lg:text-2xl font-bold tracking-wider text-white leading-none whitespace-nowrap">
              AEGIS-SHARE
            </h1>
            <p className="font-display text-[11px] sm:text-xs font-bold tracking-[0.22em] text-[#EAB308] leading-tight whitespace-nowrap">
              DISKOMLEKAU
            </p>
          </div>
          <AegisShieldEmblem className="w-8 h-8 lg:w-10 lg:h-10 shrink-0" />
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Desktop / Tablet Real Connection Status */}
          <div
            className={`hidden md:flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-mono tabular-nums whitespace-nowrap ${statusConfig.badgeClass}`}
          >
            {operationalMode === 'offline' ? (
              <Wifi className="w-3.5 h-3.5 shrink-0" />
            ) : isOnline ? (
              <Radio className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-400" />
            )}
            <span>
              {operationalMode === 'offline' || isOnline
                ? statusConfig.label
                : 'Offline · Beralih ke LAN'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setIsApkModalOpen(true)}
            className="min-h-[38px] lg:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ApkFolderIcon className="w-5 h-5" />
            <span className="hidden sm:inline">Bagikan APK</span>
            <span className="sm:hidden">APK</span>
          </button>

          <PWAInstallButton compact />
        </div>
      </header>

      {/* Alert Banners (Smart Offline Switch / Error / Share Target) */}
      {(showErrorBanner || sharedNotice || showOfflineWarning) && (
        <div className="px-3 lg:px-4 pt-2 flex flex-col gap-1.5 shrink-0 z-20">
          {showOfflineWarning && (
            <div className="px-3 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-center justify-between gap-2 flex-wrap">
              <span className="flex items-center gap-2 min-w-0">
                <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">
                  Tidak ada koneksi internet. Gunakan Mode Tanpa Internet untuk transfer Hotspot / LAN.
                </span>
              </span>
              <button
                type="button"
                onClick={() => handleModeChange('offline')}
                className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                Beralih ke Mode Tanpa Internet
              </button>
            </div>
          )}

          {showErrorBanner && errorMessage && (
            <div className="px-3 py-2 rounded-md bg-red-500/15 border border-red-500/45 text-xs text-red-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{errorMessage}</span>
              </span>
              <button
                type="button"
                onClick={clearError}
                className="p-1 rounded hover:bg-red-500/20 text-red-300 cursor-pointer shrink-0"
                aria-label="Tutup pesan error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {sharedNotice && (
            <div className="px-3 py-2 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{sharedNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setSharedNotice(null)}
                className="p-1 rounded hover:bg-emerald-500/20 text-emerald-300 cursor-pointer shrink-0"
                aria-label="Tutup notifikasi share"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* DESKTOP & TABLET LANDSCAPE: 2-COLUMN TACTICAL HUD (FIT-SCREEN 100dvh) */}
      {/* ===================================================================== */}
      <main className="hidden lg:grid lg:grid-cols-12 gap-4 p-4 flex-1 min-h-0 overflow-hidden">
        {/* KOLOM KIRI: Pemilih Mode, Pairing QR / Scanner Kamera & Status Jaringan */}
        <section className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3 min-h-0 overflow-y-auto tactical-scroll pr-0.5">
          {/* Pemilih Dua Mode Operasional Utama */}
          <ModeSelector mode={operationalMode} onChange={handleModeChange} />

          {/* Panel Pairing Aktif Sesuai Mode */}
          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={
              activeConnectedPeers.length > 0 || operationalMode === 'offline'
                ? 'emerald'
                : 'gold'
            }
          >
            {operationalMode === 'online' ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase whitespace-nowrap">
                    Pairing WebRTC P2P
                  </h2>
                  <div className="flex items-center p-0.5 rounded-md bg-[#070B14] border border-slate-800 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDesktopOnlineTab('my-qr')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        desktopOnlineTab === 'my-qr'
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      QR Saya
                    </button>
                    <button
                      type="button"
                      onClick={() => setDesktopOnlineTab('scanner')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        desktopOnlineTab === 'scanner'
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Pindai
                    </button>
                  </div>
                </div>

                {desktopOnlineTab === 'my-qr' ? (
                  <QRCodeCard
                    peerId={localPeerId}
                    onRegenerateId={regeneratePeerId}
                    disabled={
                      peerState === 'connected' || peerState === 'connecting'
                    }
                  />
                ) : (
                  <QRScannerPanel
                    onConnectTarget={connectToPeer}
                    onHotspotQrDetected={handleHotspotQrDetected}
                    isConnecting={peerState === 'connecting'}
                    connectedPeers={connectedPeers}
                    onDisconnectPeer={disconnectPeer}
                  />
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase whitespace-nowrap">
                    Hotspot Offline LAN
                  </h2>
                  <div className="flex items-center p-0.5 rounded-md bg-[#070B14] border border-slate-800 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDesktopOfflineTab('tx')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        desktopOfflineTab === 'tx'
                          ? 'bg-emerald-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Hotspot TX
                    </button>
                    <button
                      type="button"
                      onClick={() => setDesktopOfflineTab('rx')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        desktopOfflineTab === 'rx'
                          ? 'bg-emerald-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Scan RX
                    </button>
                  </div>
                </div>

                <HotspotPairingPanel
                  localPeerId={localPeerId}
                  runtimeEnv={runtimeEnv}
                  batchFiles={batchFiles}
                  pollingState={pollingState}
                  nativeHostStatus={nativeHostStatus}
                  detectedHotspot={detectedHotspot}
                  onDetectedHotspotChange={setDetectedHotspot}
                  onStartPollingConnect={connectOfflineHotspot}
                  onCancelPolling={cancelOfflinePolling}
                  onToggleNativeHost={toggleNativeLocalHost}
                  onQueueFiles={queueFiles}
                  forcedTab={desktopOfflineTab}
                  showSubTabBar={false}
                />
              </>
            )}
          </HudFrame>

          {/* Status Jaringan & Daftar Perangkat Terhubung */}
          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={
              activeConnectedPeers.length > 0
                ? 'emerald'
                : operationalMode === 'online' &&
                    (peerState === 'error' || peerState === 'disconnected')
                  ? 'red'
                  : 'slate'
            }
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase whitespace-nowrap">
                Status Jaringan &amp; Multi-HP
              </h2>
              <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
                {operationalMode === 'online' ? 'WebRTC · STUN' : 'LAN · Hotspot'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded bg-[#070B14] border border-slate-800/90 min-w-0">
                <span className="block text-[11px] text-slate-400">ID Lokal</span>
                <span className="font-mono font-bold text-amber-400 tabular-nums block truncate">
                  {localPeerId}
                </span>
              </div>
              <div className="p-2.5 rounded bg-[#070B14] border border-slate-800/90 min-w-0">
                <span className="block text-[11px] text-slate-400">
                  Perangkat Aktif
                </span>
                <span
                  className={`font-mono font-bold tabular-nums block truncate ${
                    activeConnectedPeers.length > 0
                      ? 'text-emerald-400'
                      : 'text-slate-500'
                  }`}
                >
                  {activeConnectedPeers.length > 0
                    ? `${activeConnectedPeers.length} Terhubung`
                    : 'Belum Ada'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800/80 text-[11px]">
              <span className="text-slate-400">Runtime</span>
              <span className="font-mono text-slate-200 truncate max-w-[65%]">
                {runtimeLabel}
              </span>
            </div>

            {connectedPeers.length > 0 && (
              <div className="flex flex-col gap-1.5 max-h-28 overflow-y-auto tactical-scroll">
                {connectedPeers.map((peer) => (
                  <div
                    key={peer.peerId}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-emerald-400 truncate">
                        {peer.peerId}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono whitespace-nowrap shrink-0">
                        {getRouteLabel(peer)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => disconnectPeer(peer.peerId)}
                      className="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      Putus
                    </button>
                  </div>
                ))}
              </div>
            )}

            {connectedPeers.length > 1 && (
              <button
                type="button"
                onClick={() => disconnectPeer()}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-md bg-red-500/15 border border-red-500/45 hover:bg-red-500/25 text-red-300 text-xs font-semibold transition-colors cursor-pointer"
              >
                Putuskan Semua ({connectedPeers.length} Perangkat)
              </button>
            )}

            <div className="p-2.5 rounded bg-[#070B14]/80 border border-slate-800/80 text-[11px] text-slate-400 space-y-1">
              <div className="flex items-center justify-between text-slate-200 font-medium">
                <span>
                  {operationalMode === 'online'
                    ? 'Prioritas Jalur LAN & Multi-HP'
                    : 'Alur Auto-Send Hotspot'}
                </span>
                <span className="text-emerald-400 font-mono">128 KB</span>
              </div>
              <p className="leading-relaxed">
                {operationalMode === 'online'
                  ? 'Memprioritaskan jalur Wi-Fi/Hotspot lokal bila satu jaringan. Banyak HP dapat memindai QR bergantian untuk menerima paket file.'
                  : 'Aktifkan Hotspot, siapkan file, lalu penerima memindai QR. Polling otomatis tiap 500 ms (hingga 18 detik) mengirim file begitu tersambung.'}
              </p>
            </div>
          </HudFrame>
        </section>

        {/* KOLOM KANAN: Ruang Transfer File, Progress Bar Real-time, Kecepatan MB/s & Daftar File */}
        <section className="lg:col-span-7 xl:col-span-8 flex flex-col min-h-0 overflow-hidden">
          <HudFrame
            className="p-4 h-full flex flex-col min-h-0"
            accent={
              activeTransferCount > 0
                ? 'gold'
                : operationalMode === 'offline'
                  ? 'emerald'
                  : 'slate'
            }
          >
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/90 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <ArrowLeftRight
                  className={`w-4 h-4 shrink-0 ${
                    operationalMode === 'offline'
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                  }`}
                />
                <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase truncate">
                  {operationalMode === 'offline'
                    ? 'Ruang Transfer File Offline (Hotspot)'
                    : 'Ruang Transfer File P2P'}
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-400 shrink-0 whitespace-nowrap">
                <span className="hidden xl:inline">128 KB Chunk</span>
                <span>Total: {transfers.length} file</span>
                {activeTransferCount > 0 && (
                  <span className="text-amber-400 font-semibold">
                    Aktif: {activeTransferCount}
                  </span>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0">
              <TransferWorkspace
                operationalMode={operationalMode}
                connectedPeers={connectedPeers}
                batchFiles={batchFiles}
                transfers={transfers}
                messages={messages}
                onQueueFiles={queueFiles}
                onRemoveBatchFile={removeBatchFile}
                onClearBatch={clearBatch}
                onResendBatchToAll={resendBatchToAll}
                onCancelTransfer={cancelTransfer}
                onClearCompleted={clearCompleted}
                onSendMessage={sendTextMessage}
              />
            </div>
          </HudFrame>
        </section>
      </main>

      {/* ===================================================================== */}
      {/* MOBILE PORTRAIT: RINGKAS FIT-SCREEN + NAVIGASI TAB SATU TANGAN        */}
      {/* ===================================================================== */}
      <main className="flex-1 min-h-0 flex flex-col lg:hidden overflow-hidden">
        {/* Compact Status Strip */}
        <div className="px-3 py-1.5 bg-[#0B1221] border-b border-slate-800/80 flex items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            {operationalMode === 'offline' ? (
              <Wifi
                className={`w-3.5 h-3.5 shrink-0 ${
                  activeConnectedPeers.length > 0
                    ? 'text-emerald-400'
                    : pollingState.active
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              />
            ) : (
              <Globe
                className={`w-3.5 h-3.5 shrink-0 ${
                  activeConnectedPeers.length > 0
                    ? 'text-emerald-400'
                    : peerState === 'error' || peerState === 'disconnected'
                      ? 'text-red-400'
                      : 'text-amber-400'
                }`}
              />
            )}
            <span className="font-mono font-bold text-amber-400 truncate tabular-nums">
              {localPeerId}
            </span>
            <span className="text-slate-600">·</span>
            <span
              className={`truncate font-medium tabular-nums ${
                statusConfig.tone === 'emerald'
                  ? 'text-emerald-400'
                  : statusConfig.tone === 'red'
                    ? 'text-red-400'
                    : statusConfig.tone === 'gold'
                      ? 'text-amber-300'
                      : 'text-slate-300'
              }`}
            >
              {statusConfig.shortLabel}
            </span>
          </div>

          {activeConnectedPeers.length > 0 ? (
            <button
              type="button"
              onClick={() => disconnectPeer()}
              className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-semibold shrink-0 whitespace-nowrap cursor-pointer"
            >
              {activeConnectedPeers.length > 1 ? 'Putus Semua' : 'Putus'}
            </button>
          ) : operationalMode === 'offline' && pollingState.active ? (
            <button
              type="button"
              onClick={cancelOfflinePolling}
              className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-semibold shrink-0 whitespace-nowrap cursor-pointer"
            >
              Batal
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopyAutoLink}
              className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 text-[11px] flex items-center gap-1 shrink-0 whitespace-nowrap cursor-pointer"
            >
              {copiedQuickLink ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-emerald-300">Disalin</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3 h-3 text-amber-400" />
                  <span>Link</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Pemilih Dua Mode Operasional (Compact Mobile) */}
        <div className="px-3 pt-2 pb-1 shrink-0 bg-[#070B14]/70">
          <ModeSelector
            mode={operationalMode}
            onChange={handleModeChange}
            compact
          />
        </div>

        {/* Mobile Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 tactical-scroll">
          {mobileTab === 'qr' &&
            (operationalMode === 'online' ? (
              <HudFrame className="p-3.5" accent="gold">
                <div className="flex items-center justify-between mb-3 gap-2">
                  <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                    QR Code Pairing Saya
                  </h2>
                  <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                    {activeConnectedPeers.length > 0
                      ? `${activeConnectedPeers.length} HP Aktif`
                      : 'Siap Multi-HP'}
                  </span>
                </div>
                <QRCodeCard
                  peerId={localPeerId}
                  onRegenerateId={regeneratePeerId}
                  disabled={
                    peerState === 'connected' || peerState === 'connecting'
                  }
                />
                <p className="mt-3 text-[11px] text-slate-400 text-center leading-relaxed">
                  Banyak HP dapat memindai QR Code ini secara bergantian untuk langsung menerima paket file Anda.
                </p>
                {connectedPeers.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-slate-800 flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold text-emerald-400">
                      Perangkat Terhubung ({connectedPeers.length})
                    </span>
                    {connectedPeers.map((peer) => (
                      <div
                        key={peer.peerId}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-slate-100 truncate">
                            {peer.peerId}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                            {getRouteLabel(peer)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => disconnectPeer(peer.peerId)}
                          className="px-2 py-0.5 rounded bg-red-500/15 text-red-300 text-[11px] cursor-pointer shrink-0"
                        >
                          Putus
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </HudFrame>
            ) : (
              <HudFrame className="p-3.5" accent="emerald">
                <div className="flex items-center justify-between mb-3 gap-2">
                  <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                    Hotspot TX (Auto-Send)
                  </h2>
                  <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                    Offline LAN
                  </span>
                </div>
                <HotspotPairingPanel
                  localPeerId={localPeerId}
                  runtimeEnv={runtimeEnv}
                  batchFiles={batchFiles}
                  pollingState={pollingState}
                  nativeHostStatus={nativeHostStatus}
                  detectedHotspot={detectedHotspot}
                  onDetectedHotspotChange={setDetectedHotspot}
                  onStartPollingConnect={connectOfflineHotspot}
                  onCancelPolling={cancelOfflinePolling}
                  onToggleNativeHost={toggleNativeLocalHost}
                  onQueueFiles={queueFiles}
                  forcedTab="tx"
                  showSubTabBar={false}
                />
              </HudFrame>
            ))}

          {mobileTab === 'scan' &&
            (operationalMode === 'online' ? (
              <HudFrame
                className="p-3.5"
                accent={activeConnectedPeers.length > 0 ? 'emerald' : 'gold'}
              >
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                    Pindai QR &amp; Hubungkan
                  </h2>
                </div>
                <QRScannerPanel
                  onConnectTarget={(target) => {
                    connectToPeer(target);
                  }}
                  onHotspotQrDetected={handleHotspotQrDetected}
                  isConnecting={peerState === 'connecting'}
                  connectedPeers={connectedPeers}
                  onDisconnectPeer={disconnectPeer}
                />
              </HudFrame>
            ) : (
              <HudFrame className="p-3.5" accent="emerald">
                <div className="flex items-center justify-between mb-3 gap-2">
                  <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                    Scan QR Hotspot (RX)
                  </h2>
                  <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                    Auto-Retry 500ms
                  </span>
                </div>
                <HotspotPairingPanel
                  localPeerId={localPeerId}
                  runtimeEnv={runtimeEnv}
                  batchFiles={batchFiles}
                  pollingState={pollingState}
                  nativeHostStatus={nativeHostStatus}
                  detectedHotspot={detectedHotspot}
                  onDetectedHotspotChange={setDetectedHotspot}
                  onStartPollingConnect={connectOfflineHotspot}
                  onCancelPolling={cancelOfflinePolling}
                  onToggleNativeHost={toggleNativeLocalHost}
                  onQueueFiles={queueFiles}
                  forcedTab="rx"
                  showSubTabBar={false}
                />
              </HudFrame>
            ))}

          {mobileTab === 'transfer' && (
            <HudFrame
              className="p-3.5 h-full flex flex-col min-h-[380px]"
              accent={operationalMode === 'offline' ? 'emerald' : 'gold'}
            >
              <TransferWorkspace
                operationalMode={operationalMode}
                connectedPeers={connectedPeers}
                batchFiles={batchFiles}
                transfers={transfers}
                messages={messages}
                onQueueFiles={queueFiles}
                onRemoveBatchFile={removeBatchFile}
                onClearBatch={clearBatch}
                onResendBatchToAll={resendBatchToAll}
                onCancelTransfer={cancelTransfer}
                onClearCompleted={clearCompleted}
                onSendMessage={sendTextMessage}
              />
            </HudFrame>
          )}

          {mobileTab === 'network' && (
            <div className="flex flex-col gap-3">
              <HudFrame
                className="p-3.5 space-y-3"
                accent={activeConnectedPeers.length > 0 ? 'emerald' : 'slate'}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                    Koneksi &amp; Multi-HP
                  </h2>
                  <span className="font-mono text-[11px] text-slate-400">
                    {operationalMode === 'online' ? 'Mode Internet' : 'Offline LAN'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded bg-[#070B14] border border-slate-800 min-w-0">
                    <span className="block text-[11px] text-slate-400">
                      ID Lokal
                    </span>
                    <span className="font-mono font-bold text-amber-400 block truncate tabular-nums">
                      {localPeerId}
                    </span>
                  </div>
                  <div className="p-2.5 rounded bg-[#070B14] border border-slate-800 min-w-0">
                    <span className="block text-[11px] text-slate-400">
                      Perangkat Aktif
                    </span>
                    <span className="font-mono font-bold text-emerald-400 block truncate tabular-nums">
                      {activeConnectedPeers.length} Terhubung
                    </span>
                  </div>
                </div>

                <div className="p-2.5 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-400">Runtime</span>
                  <span className="font-mono text-slate-200">{runtimeLabel}</span>
                </div>

                <div className="p-2.5 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-400">Mesin Chunk</span>
                  <span className="font-mono text-emerald-400">
                    128 KB · Backpressure
                  </span>
                </div>

                {connectedPeers.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-emerald-400">
                      Daftar Perangkat ({connectedPeers.length})
                    </span>
                    {connectedPeers.map((peer) => (
                      <div
                        key={peer.peerId}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded bg-[#070B14] border border-slate-800 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-slate-100 truncate">
                            {peer.peerId}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                            {getRouteLabel(peer)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => disconnectPeer(peer.peerId)}
                          className="min-h-[32px] px-2.5 py-1 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-medium cursor-pointer shrink-0"
                        >
                          Putus
                        </button>
                      </div>
                    ))}
                    {connectedPeers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => disconnectPeer()}
                        className="w-full min-h-[42px] px-3 py-2 rounded-md bg-red-500/15 border border-red-500/45 text-red-300 text-xs font-semibold cursor-pointer"
                      >
                        Putuskan Semua ({connectedPeers.length})
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleCopyAutoLink}
                  className="w-full min-h-[44px] px-3 py-2 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  {copiedQuickLink ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-400" />
                      <span>Link Auto-Connect Tersalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Salin Link ?targetId={localPeerId}</span>
                    </>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsApkModalOpen(true)}
                    className="flex-1 min-h-[44px] px-3 py-2 rounded-md bg-amber-500 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ApkFolderIcon className="w-5 h-5" />
                    <span>Bagikan APK</span>
                  </button>
                  <PWAInstallButton />
                </div>
              </HudFrame>
            </div>
          )}
        </div>

        {/* Bottom Ergonomic 4-Column Thumb-Zone Tab Bar */}
        <nav
          aria-label="Navigasi Utama Mobile"
          className="h-14 shrink-0 bg-[#0B1221]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-4 z-30"
        >
          <button
            type="button"
            onClick={() => setMobileTab('qr')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'qr'
                ? operationalMode === 'offline'
                  ? 'text-emerald-400 bg-emerald-500/10'
                  : 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            {operationalMode === 'offline' ? (
              <Radio className="w-4 h-4" />
            ) : (
              <QrCode className="w-4 h-4" />
            )}
            <span>{operationalMode === 'offline' ? 'Hotspot TX' : 'QR Saya'}</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('scan')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'scan'
                ? operationalMode === 'offline'
                  ? 'text-emerald-400 bg-emerald-500/10'
                  : 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <ScanLine className="w-4 h-4" />
            <span>{operationalMode === 'offline' ? 'Scan RX' : 'Pindai'}</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('transfer')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'transfer'
                ? operationalMode === 'offline'
                  ? 'text-emerald-400 bg-emerald-500/10'
                  : 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <ArrowLeftRight className="w-4 h-4" />
            <span className="tabular-nums">
              Transfer{activeTransferCount > 0 ? ` (${activeTransferCount})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('network')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'network'
                ? operationalMode === 'offline'
                  ? 'text-emerald-400 bg-emerald-500/10'
                  : 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <Wifi className="w-4 h-4" />
            <span>Jaringan</span>
          </button>
        </nav>
      </main>

      {/* Modal Bagikan APK */}
      <ShareApkModal
        isOpen={isApkModalOpen}
        onClose={() => setIsApkModalOpen(false)}
      />
    </div>
  );
}
