import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Copy,
  Check,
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
import { HotspotPairingPanel } from './components/HotspotPairingPanel';
import { usePeerTransfer } from './hooks/usePeerTransfer';
import { useOnlineStatus } from './hooks/usePWAInstall';
import { buildPairingUrl } from './utils/formatters';

type MobileTab = 'qr' | 'scan' | 'transfer' | 'hotspot' | 'network';
type DesktopLeftTab = 'my-qr' | 'scanner' | 'hotspot';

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

export default function App() {
  const isOnline = useOnlineStatus();

  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { targetId: null, autoConnect: false, shareTarget: false, sharedText: null as { title?: string; text: string; url?: string } | null };
    }
    const params = new URLSearchParams(window.location.search);
    const targetId =
      params.get('targetId') ||
      params.get('target') ||
      params.get('peerId') ||
      params.get('connect');
    const autoConnect = params.get('autoConnect') === 'true' || Boolean(targetId);
    const shareTarget = params.get('share_target') === '1';

    const title = params.get('title') || undefined;
    const text = params.get('text') || '';
    const url = params.get('url') || undefined;
    const combinedText = [title, text, url].filter(Boolean).join(' ').trim();

    return {
      targetId: targetId ? targetId.trim().toUpperCase() : null,
      autoConnect,
      shareTarget,
      sharedText: combinedText ? { title, text: text || url || title || '', url } : null,
    };
  }, []);

  const {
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
    clearError,
  } = usePeerTransfer(initialParams.autoConnect ? initialParams.targetId : null);

  const [mobileTab, setMobileTab] = useState<MobileTab>(() =>
    initialParams.shareTarget || initialParams.sharedText ? 'transfer' : 'qr'
  );
  const [desktopLeftTab, setDesktopLeftTab] = useState<DesktopLeftTab>('my-qr');
  const [isApkModalOpen, setIsApkModalOpen] = useState(false);
  const [sharedNotice, setSharedNotice] = useState<string | null>(null);
  const [copiedQuickLink, setCopiedQuickLink] = useState(false);
  const [pendingSharedText, setPendingSharedText] = useState<{
    title?: string;
    text: string;
    url?: string;
  } | null>(initialParams.sharedText);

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
            `${restoredFiles.length} file dari aplikasi lain siap dikirim. Hubungkan perangkat tujuan.`
          );
        } else if (meta.text || meta.url || meta.title) {
          setPendingSharedText({
            title: meta.title || undefined,
            text: meta.text || meta.url || meta.title || '',
            url: meta.url || undefined,
          });
          setMobileTab('transfer');
          setSharedNotice('Tautan/teks dari aplikasi lain siap diteruskan ke perangkat tujuan.');
        }

        if (window.history.replaceState) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      } catch {
        // Ignore share target read errors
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

  const lastAutoSwitchedIncomingIdRef = React.useRef<string | null>(null);

  // Switch mobile tab to Transfer automatically only when a new incoming transfer starts
  useEffect(() => {
    const incomingActive = transfers.find(
      (t) => t.direction === 'incoming' && t.status === 'transferring'
    );
    if (incomingActive && lastAutoSwitchedIncomingIdRef.current !== incomingActive.id) {
      lastAutoSwitchedIncomingIdRef.current = incomingActive.id;
      setMobileTab('transfer');
    }
  }, [transfers]);

  const activeTransferCount = transfers.filter(
    (t) => t.status === 'transferring' || t.status === 'queued'
  ).length;

  const activeConnectedPeers = connectedPeers.filter((p) => p.status === 'connected');

  const statusConfig = useMemo(() => {
    switch (peerState) {
      case 'connected':
        return {
          label:
            activeConnectedPeers.length > 1
              ? `Terhubung · ${activeConnectedPeers.length} Perangkat`
              : `Terhubung · ${remotePeerId}`,
          shortLabel:
            activeConnectedPeers.length > 1
              ? `${activeConnectedPeers.length} HP Aktif`
              : remotePeerId || 'Terhubung',
          tone: 'emerald' as const,
          badgeClass: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300',
        };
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
          label: 'Koneksi Terputus',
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
  }, [activeConnectedPeers.length, localPeerId, peerState, remotePeerId]);

  const handleCopyAutoLink = async () => {
    try {
      await navigator.clipboard.writeText(buildPairingUrl(localPeerId));
      setCopiedQuickLink(true);
      setTimeout(() => setCopiedQuickLink(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="h-[100dvh] w-full flex flex-col overflow-hidden hud-grid-bg text-slate-100">
      {/* HEADER TACTICAL BAR */}
      <header className="h-12 lg:h-16 px-3 sm:px-5 border-b border-slate-800/90 bg-[#070B14]/95 backdrop-blur-md flex items-center justify-between gap-3 shrink-0 z-30">
        {/* Identity Lockup */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <TniAuEmblem className="w-8 h-8 lg:w-10 lg:h-10" />
          <div className="min-w-0">
            <h1 className="font-display text-lg sm:text-xl lg:text-2xl font-bold tracking-wider text-white leading-none whitespace-nowrap">
              AEGIS-SHARE
            </h1>
            <p className="font-display text-[11px] sm:text-xs font-bold tracking-[0.22em] text-[#EAB308] leading-tight whitespace-nowrap">
              DISKOMLEKAU
            </p>
          </div>
          <AegisShieldEmblem className="w-8 h-8 lg:w-10 lg:h-10" />
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Desktop / Tablet Real Connection Status */}
          <div
            className={`hidden md:flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-mono tabular-nums whitespace-nowrap ${statusConfig.badgeClass}`}
          >
            {isOnline ? (
              <Radio className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-400" />
            )}
            <span>{isOnline ? statusConfig.label : 'Offline (Mode Lokal)'}</span>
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

      {/* Alert Banners (Error / Share Target / Offline) */}
      {(errorMessage || sharedNotice || !isOnline) && (
        <div className="px-3 lg:px-4 pt-2 flex flex-col gap-1.5 shrink-0 z-20">
          {!isOnline && (
            <div className="px-3 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-300 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
                Perangkat sedang offline. Aset PWA tetap tersedia; transfer P2P memerlukan jaringan aktif / hotspot lokal.
              </span>
            </div>
          )}

          {errorMessage && (
            <div className="px-3 py-2 rounded-md bg-red-500/15 border border-red-500/45 text-xs text-red-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{errorMessage}</span>
              </span>
              <button
                type="button"
                onClick={clearError}
                className="p-1 rounded hover:bg-red-500/20 text-red-300 cursor-pointer"
                aria-label="Tutup pesan error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {sharedNotice && (
            <div className="px-3 py-2 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{sharedNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setSharedNotice(null)}
                className="p-1 rounded hover:bg-emerald-500/20 text-emerald-300 cursor-pointer"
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
        {/* KOLOM KIRI: QR Code Pairing / Scanner Kamera & Status Jaringan */}
        <section className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3 min-h-0 overflow-y-auto tactical-scroll pr-0.5">
          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={peerState === 'connected' ? 'emerald' : 'gold'}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase">
                Pairing Perangkat P2P
              </h2>
              <div className="flex items-center p-0.5 rounded-md bg-[#070B14] border border-slate-800">
                <button
                  type="button"
                  onClick={() => setDesktopLeftTab('my-qr')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    desktopLeftTab === 'my-qr'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  QR Saya
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopLeftTab('scanner')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    desktopLeftTab === 'scanner'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Pindai
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopLeftTab('hotspot')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    desktopLeftTab === 'hotspot'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Hotspot TX
                </button>
              </div>
            </div>

            {desktopLeftTab === 'my-qr' && (
              <QRCodeCard
                peerId={localPeerId}
                onRegenerateId={regeneratePeerId}
                disabled={peerState === 'connected' || peerState === 'connecting'}
              />
            )}
            {desktopLeftTab === 'scanner' && (
              <QRScannerPanel
                onConnectTarget={connectToPeer}
                isConnecting={peerState === 'connecting'}
                connectedPeers={connectedPeers}
                onDisconnectPeer={disconnectPeer}
              />
            )}
            {desktopLeftTab === 'hotspot' && (
              <div className="w-full">
                <HotspotPairingPanel
                  localPeerId={localPeerId}
                  batchFiles={batchFiles}
                  connectedPeers={connectedPeers}
                  onConnectTarget={connectToPeer}
                  onDisconnectPeer={disconnectPeer}
                />
              </div>
            )}
          </HudFrame>

          {/* Status Jaringan & Daftar Perangkat Terhubung */}
          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={
              peerState === 'connected'
                ? 'emerald'
                : peerState === 'error' || peerState === 'disconnected'
                ? 'red'
                : 'slate'
            }
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase">
                Status Jaringan & Multi-HP
              </h2>
              <span className="font-mono text-[11px] text-slate-400">WebRTC · STUN</span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded bg-[#070B14] border border-slate-800/90">
                <span className="block text-[11px] text-slate-400">ID Lokal</span>
                <span className="font-mono font-bold text-amber-400 tabular-nums">
                  {localPeerId}
                </span>
              </div>
              <div className="p-2.5 rounded bg-[#070B14] border border-slate-800/90">
                <span className="block text-[11px] text-slate-400">Perangkat Aktif</span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    activeConnectedPeers.length > 0 ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  {activeConnectedPeers.length > 0
                    ? `${activeConnectedPeers.length} Terhubung`
                    : 'Belum Ada'}
                </span>
              </div>
            </div>

            {connectedPeers.length > 0 && (
              <div className="flex flex-col gap-1.5 max-h-28 overflow-y-auto tactical-scroll">
                {connectedPeers.map((peer) => (
                  <div
                    key={peer.peerId}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-emerald-400 truncate">
                        {peer.peerId}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {peer.status === 'connected' ? 'Aktif' : 'Menghubungkan'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => disconnectPeer(peer.peerId)}
                      className="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 text-[11px] font-medium cursor-pointer shrink-0"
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

            <div className="p-2.5 rounded bg-[#070B14]/80 border border-slate-800/80 text-[11px] text-slate-400 space-y-1.5">
              <div className="flex items-center justify-between text-slate-300 font-medium">
                <span>Kirim Banyak HP Bergantian</span>
                <span className="text-emerald-400 font-mono">Aktif</span>
              </div>
              <p>
                Pilih file sekali lalu biarkan banyak HP memindai QR Anda bergantian, atau pindai QR banyak HP lewat Mode Scan Beruntun.
              </p>
            </div>
          </HudFrame>
        </section>

        {/* KOLOM KANAN: Ruang Transfer File, Progress Bar Real-time, Kecepatan MB/s & Daftar File */}
        <section className="lg:col-span-7 xl:col-span-8 flex flex-col min-h-0 overflow-hidden">
          <HudFrame
            className="p-4 h-full flex flex-col min-h-0"
            accent={activeTransferCount > 0 ? 'gold' : 'slate'}
          >
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/90 shrink-0">
              <div className="flex items-center gap-2.5">
                <ArrowLeftRight className="w-4 h-4 text-amber-400" />
                <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase">
                  Ruang Transfer File P2P
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-400">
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
            <Wifi
              className={`w-3.5 h-3.5 shrink-0 ${
                peerState === 'connected'
                  ? 'text-emerald-400'
                  : peerState === 'error' || peerState === 'disconnected'
                  ? 'text-red-400'
                  : 'text-amber-400'
              }`}
            />
            <span className="font-mono font-bold text-amber-400 truncate">
              {localPeerId}
            </span>
            <span className="text-slate-500">·</span>
            <span
              className={`truncate font-medium ${
                peerState === 'connected'
                  ? 'text-emerald-400'
                  : peerState === 'error' || peerState === 'disconnected'
                  ? 'text-red-400'
                  : 'text-slate-300'
              }`}
            >
              {statusConfig.shortLabel}
            </span>
          </div>

          {peerState === 'connected' ? (
            <button
              type="button"
              onClick={() => disconnectPeer()}
              className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-semibold shrink-0 cursor-pointer"
            >
              {activeConnectedPeers.length > 1 ? 'Putus Semua' : 'Putus'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopyAutoLink}
              className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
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

        {/* Mobile Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 tactical-scroll">
          {mobileTab === 'qr' && (
            <HudFrame className="p-3.5" accent="gold">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  QR Code Pairing Saya
                </h2>
                <span className="text-[11px] font-mono text-emerald-400">
                  {activeConnectedPeers.length > 0
                    ? `${activeConnectedPeers.length} HP Terhubung`
                    : 'Siap Multi-HP'}
                </span>
              </div>
              <QRCodeCard
                peerId={localPeerId}
                onRegenerateId={regeneratePeerId}
                disabled={peerState === 'connected' || peerState === 'connecting'}
              />
              <p className="mt-3 text-[11px] text-slate-400 text-center">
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
                      className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800 text-xs"
                    >
                      <span className="font-mono font-semibold text-slate-100">
                        {peer.peerId}
                      </span>
                      <button
                        type="button"
                        onClick={() => disconnectPeer(peer.peerId)}
                        className="px-2 py-0.5 rounded bg-red-500/15 text-red-300 text-[11px] cursor-pointer"
                      >
                        Putus
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </HudFrame>
          )}

          {mobileTab === 'scan' && (
            <HudFrame
              className="p-3.5"
              accent={peerState === 'connected' ? 'emerald' : 'gold'}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  Pindai QR & Hubungkan
                </h2>
              </div>
              <QRScannerPanel
                onConnectTarget={(target) => {
                  connectToPeer(target);
                }}
                isConnecting={peerState === 'connecting'}
                connectedPeers={connectedPeers}
                onDisconnectPeer={disconnectPeer}
              />
            </HudFrame>
          )}

          {mobileTab === 'transfer' && (
            <HudFrame className="p-3.5 h-full flex flex-col min-h-[380px]" accent="gold">
              <TransferWorkspace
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

          {mobileTab === 'hotspot' && (
            <div className="h-full flex flex-col min-h-0">
              <HotspotPairingPanel
                localPeerId={localPeerId}
                batchFiles={batchFiles}
                connectedPeers={connectedPeers}
                onConnectTarget={connectToPeer}
                onDisconnectPeer={disconnectPeer}
              />
            </div>
          )}

          {mobileTab === 'network' && (
            <div className="flex flex-col gap-3">
              <HudFrame
                className="p-3.5 space-y-3"
                accent={peerState === 'connected' ? 'emerald' : 'slate'}
              >
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  Koneksi &amp; Multi-HP
                </h2>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded bg-[#070B14] border border-slate-800">
                    <span className="block text-[11px] text-slate-400">ID Lokal</span>
                    <span className="font-mono font-bold text-amber-400">{localPeerId}</span>
                  </div>
                  <div className="p-2.5 rounded bg-[#070B14] border border-slate-800">
                    <span className="block text-[11px] text-slate-400">Perangkat Aktif</span>
                    <span className="font-mono font-bold text-emerald-400">
                      {activeConnectedPeers.length} Terhubung
                    </span>
                  </div>
                </div>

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

        {/* Bottom Ergonomic Thumb-Zone Tab Bar */}
        <nav
          aria-label="Navigasi Utama Mobile"
          className="h-14 shrink-0 bg-[#0B1221]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-5 z-30"
        >
          <button
            type="button"
            onClick={() => setMobileTab('qr')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
              mobileTab === 'qr' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
            }`}
          >
            <QrCode className="w-4 h-4" />
            <span>QR Saya</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('scan')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
              mobileTab === 'scan' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
            }`}
          >
            <ScanLine className="w-4 h-4" />
            <span>Pindai</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('transfer')}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
              mobileTab === 'transfer' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
            }`}
          >
            <ArrowLeftRight className="w-4 h-4" />
            <span>
              Transfer{activeTransferCount > 0 ? ` (${activeTransferCount})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('hotspot')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
              mobileTab === 'hotspot' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
            }`}
          >
            <Radio className="w-4 h-4" />
            <span>Hotspot TX</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('network')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
              mobileTab === 'network' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400'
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
