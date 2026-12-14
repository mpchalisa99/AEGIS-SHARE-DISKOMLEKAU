import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  QrCode,
  Radio,
  ScanLine,
  ShieldCheck,
  Wifi,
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
import { WifiMasterControlCard } from './components/WifiMasterControlCard';
import { ShareApkModal } from './components/ShareApkModal';
import { PWAInstallButton } from './components/PWAInstallModal';
import { usePeerTransfer } from './hooks/usePeerTransfer';
import { getRuntimeLabel } from './services/localOfflineTransferService';
import { LocalSessionQRPayload } from './types/p2p';

type MobileTab = 'master' | 'qr' | 'scan' | 'transfer';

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
  const initialShareParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return {
        shareTarget: false,
        sharedText: null as { title?: string; text: string; url?: string } | null,
      };
    }
    const params = new URLSearchParams(window.location.search);
    const shareTarget = params.get('share_target') === '1';
    const title = params.get('title') || undefined;
    const text = params.get('text') || '';
    const url = params.get('url') || undefined;
    const combinedText = [title, text, url].filter(Boolean).join(' ').trim();

    return {
      shareTarget,
      sharedText: combinedText
        ? { title, text: text || url || title || '', url }
        : null,
    };
  }, []);

  const {
    runtimeEnv,
    isCapacitorNative,
    localPeerId,
    masterName,
    setMasterName,
    localHint,
    hotspotProfile,
    localSessionPayload,
    sessionRole,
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
    clearError,
    clearNotice,
  } = usePeerTransfer();

  const [desktopLeftPanel, setDesktopLeftPanel] = useState<'qr' | 'scan'>('qr');
  const [mobileTab, setMobileTab] = useState<MobileTab>(() =>
    initialShareParams.shareTarget || initialShareParams.sharedText
      ? 'transfer'
      : 'master'
  );
  const [isApkModalOpen, setIsApkModalOpen] = useState(false);
  const [sharedNotice, setSharedNotice] = useState<string | null>(null);
  const [pendingSharedText, setPendingSharedText] = useState<{
    title?: string;
    text: string;
    url?: string;
  } | null>(initialShareParams.sharedText);

  const quickFileInputRef = useRef<HTMLInputElement | null>(null);

  // Read Web Share Target files stored by Service Worker (/sw.js)
  useEffect(() => {
    if (!initialShareParams.shareTarget || typeof caches === 'undefined') return;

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
            `${restoredFiles.length} file dari aplikasi lain siap disiarkan via Wi-Fi Master.`
          );
        } else if (meta.text || meta.url || meta.title) {
          setPendingSharedText({
            title: meta.title || undefined,
            text: meta.text || meta.url || meta.title || '',
            url: meta.url || undefined,
          });
          setMobileTab('transfer');
          setSharedNotice(
            'Teks/tautan dari aplikasi lain siap diteruskan ke perangkat terhubung.'
          );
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
  }, [initialShareParams.shareTarget, queueFiles]);

  // Forward pending shared text once connected
  useEffect(() => {
    const hasConnected = connectedPeers.some((p) => p.status === 'connected');
    if (hasConnected && pendingSharedText) {
      const sent = sendTextMessage(pendingSharedText);
      if (sent) {
        setPendingSharedText(null);
        setSharedNotice('Catatan lintas aplikasi berhasil diteruskan.');
        setTimeout(() => setSharedNotice(null), 3000);
      }
    }
  }, [connectedPeers, pendingSharedText, sendTextMessage]);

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

  const handleShowLocalQr = useCallback(() => {
    setDesktopLeftPanel('qr');
    setMobileTab('qr');
  }, []);

  const handleScanLocalQr = useCallback(() => {
    setDesktopLeftPanel('scan');
    setMobileTab('scan');
  }, []);

  const handleConnectLocalSession = useCallback(
    (session: LocalSessionQRPayload) => {
      connectViaLocalSessionQR(session);
    },
    [connectViaLocalSessionQR]
  );

  const activeTransferCount = transfers.filter(
    (t) => t.status === 'transferring' || t.status === 'queued'
  ).length;

  const activeConnectedPeers = connectedPeers.filter(
    (p) => p.status === 'connected'
  );

  const statusConfig = useMemo(() => {
    if (sessionRole === 'master') {
      return {
        label: `Wi-Fi Master · ${activeConnectedPeers.length} Penerima`,
        shortLabel: `Master · ${activeConnectedPeers.length} Client`,
        badgeClass: 'border-amber-500/50 bg-amber-500/15 text-amber-300',
        shortToneClass: 'text-amber-300',
      };
    }

    if (sessionRole === 'client') {
      if (activeConnectedPeers.length > 0) {
        const masterLabel =
          activeConnectedPeers[0].name || activeConnectedPeers[0].peerId;
        return {
          label: `Terhubung · ${masterLabel}`,
          shortLabel: `Client · ${masterLabel}`,
          badgeClass: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300',
          shortToneClass: 'text-emerald-400',
        };
      }
      return {
        label: pollingState.active
          ? `Menyambung Lokal (${pollingState.attempt}/${pollingState.maxAttempts})`
          : 'Client Siaga · Menunggu Master',
        shortLabel: pollingState.active
          ? `Polling ${pollingState.attempt}/${pollingState.maxAttempts}`
          : 'Menunggu Master',
        badgeClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
        shortToneClass: 'text-emerald-300',
      };
    }

    return {
      label: `Offline Siaga · ${localPeerId}`,
      shortLabel: 'Siaga Lokal',
      badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      shortToneClass: 'text-emerald-400',
    };
  }, [
    activeConnectedPeers,
    localPeerId,
    pollingState.active,
    pollingState.attempt,
    pollingState.maxAttempts,
    sessionRole,
  ]);

  const runtimeLabel = useMemo(() => getRuntimeLabel(runtimeEnv), [runtimeEnv]);

  return (
    <div className="h-[100dvh] w-full flex flex-col overflow-hidden hud-grid-bg text-slate-100">
      {/* Hidden quick file picker for Master control card */}
      <input
        ref={quickFileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            queueFiles(Array.from(e.target.files));
            setMobileTab('transfer');
          }
          e.target.value = '';
        }}
      />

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
          <div
            className={`hidden md:flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-mono tabular-nums whitespace-nowrap ${statusConfig.badgeClass}`}
          >
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            <span>{statusConfig.label}</span>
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

      {/* Alert Banners (Error / Status Notice / Share Target) */}
      {(errorMessage || statusNotice || sharedNotice) && (
        <div className="px-3 lg:px-4 pt-2 flex flex-col gap-1.5 shrink-0 z-20">
          {errorMessage && (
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

          {statusNotice && (
            <div className="px-3 py-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{statusNotice}</span>
              </span>
              <button
                type="button"
                onClick={clearNotice}
                className="p-1 rounded hover:bg-emerald-500/20 text-emerald-300 cursor-pointer shrink-0"
                aria-label="Tutup status"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {sharedNotice && (
            <div className="px-3 py-1.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-xs text-amber-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{sharedNotice}</span>
              </span>
              <button
                type="button"
                onClick={() => setSharedNotice(null)}
                className="p-1 rounded hover:bg-amber-500/20 text-amber-300 cursor-pointer shrink-0"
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
        {/* KOLOM KIRI: 1-Klik Wi-Fi Master/Client & QR Sesi Lokal (100% Tanpa Internet) */}
        <section className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3 min-h-0 overflow-y-auto tactical-scroll pr-0.5">
          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={
              sessionRole === 'master'
                ? 'gold'
                : activeConnectedPeers.length > 0
                ? 'emerald'
                : 'slate'
            }
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase whitespace-nowrap">
                Kontrol Wi-Fi Master 1-to-Many
              </h2>
              <span className="font-mono text-[11px] text-emerald-400 whitespace-nowrap">
                100% Offline
              </span>
            </div>

            <WifiMasterControlCard
              sessionRole={sessionRole}
              localPeerId={localPeerId}
              masterName={masterName}
              onMasterNameChange={setMasterName}
              localHint={localHint}
              runtimeEnv={runtimeEnv}
              isCapacitorNative={isCapacitorNative}
              isBusy={isBusyAction}
              connectedPeers={connectedPeers}
              activePanel={desktopLeftPanel}
              onShowLocalQr={handleShowLocalQr}
              onScanLocalQr={handleScanLocalQr}
              onStartMaster={startWifiMaster}
              onJoinMaster={() => joinWifiMaster()}
              onStopSession={stopSession}
              onPickFiles={() => quickFileInputRef.current?.click()}
              onDisconnectPeer={disconnectPeer}
            />
          </HudFrame>

          <HudFrame
            className="p-4 flex flex-col gap-3 shrink-0"
            accent={desktopLeftPanel === 'scan' ? 'emerald' : 'gold'}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase whitespace-nowrap">
                {desktopLeftPanel === 'qr'
                  ? 'QR Kunci Sesi Lokal'
                  : 'Pemindai QR Sesi Lokal'}
              </h2>
              <div className="flex items-center p-0.5 rounded-md bg-[#070B14] border border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setDesktopLeftPanel('qr')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    desktopLeftPanel === 'qr'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  QR Sesi
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopLeftPanel('scan')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    desktopLeftPanel === 'scan'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Scan QR
                </button>
              </div>
            </div>

            {desktopLeftPanel === 'qr' ? (
              <QRCodeCard
                sessionPayload={localSessionPayload}
                hotspotProfile={hotspotProfile}
                onRegenerateId={regeneratePeerId}
                disabled={sessionRole !== 'idle'}
              />
            ) : (
              <QRScannerPanel
                onConnectLocalSession={handleConnectLocalSession}
                isConnecting={isBusyAction}
                connectedPeers={connectedPeers}
                pollingState={pollingState}
                onCancelPolling={cancelOfflinePolling}
                onDisconnectPeer={disconnectPeer}
              />
            )}
          </HudFrame>
        </section>

        {/* KOLOM KANAN: Ruang Transfer File, Progress Bar Real-time, Kecepatan MB/s & Daftar File */}
        <section className="lg:col-span-7 xl:col-span-8 flex flex-col min-h-0 overflow-hidden">
          <HudFrame
            className="p-4 h-full flex flex-col min-h-0"
            accent={
              activeTransferCount > 0
                ? 'gold'
                : activeConnectedPeers.length > 0
                ? 'emerald'
                : 'slate'
            }
          >
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/90 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <ArrowLeftRight className="w-4 h-4 text-amber-400 shrink-0" />
                <h2 className="font-display text-base font-bold tracking-wide text-slate-100 uppercase truncate">
                  Ruang Transfer &amp; Broadcast File
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-400 shrink-0 whitespace-nowrap">
                <span className="hidden xl:inline">{runtimeLabel}</span>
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
                sessionRole={sessionRole}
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
                sessionRole === 'master'
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            />
            <span className="font-mono font-bold text-amber-400 truncate tabular-nums">
              {localPeerId}
            </span>
            <span className="text-slate-600">·</span>
            <span
              className={`truncate font-medium tabular-nums ${statusConfig.shortToneClass}`}
            >
              {statusConfig.shortLabel}
            </span>
          </div>

          {sessionRole !== 'idle' && (
            <button
              type="button"
              onClick={stopSession}
              className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-semibold shrink-0 whitespace-nowrap cursor-pointer"
            >
              Hentikan
            </button>
          )}
        </div>

        {/* Mobile Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 tactical-scroll">
          {mobileTab === 'master' && (
            <HudFrame
              className="p-3.5"
              accent={sessionRole === 'master' ? 'gold' : 'emerald'}
            >
              <div className="flex items-center justify-between mb-3 gap-2">
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  Wi-Fi Master 1-to-Many
                </h2>
                <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                  Tanpa Internet
                </span>
              </div>
              <WifiMasterControlCard
                sessionRole={sessionRole}
                localPeerId={localPeerId}
                masterName={masterName}
                onMasterNameChange={setMasterName}
                localHint={localHint}
                runtimeEnv={runtimeEnv}
                isCapacitorNative={isCapacitorNative}
                isBusy={isBusyAction}
                connectedPeers={connectedPeers}
                activePanel="qr"
                onShowLocalQr={handleShowLocalQr}
                onScanLocalQr={handleScanLocalQr}
                onStartMaster={startWifiMaster}
                onJoinMaster={() => joinWifiMaster()}
                onStopSession={stopSession}
                onPickFiles={() => quickFileInputRef.current?.click()}
                onDisconnectPeer={disconnectPeer}
              />
            </HudFrame>
          )}

          {mobileTab === 'qr' && (
            <HudFrame className="p-3.5" accent="gold">
              <div className="flex items-center justify-between mb-3 gap-2">
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  Tampilkan QR Sesi Lokal
                </h2>
                <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                  Offline JSON
                </span>
              </div>
              <QRCodeCard
                sessionPayload={localSessionPayload}
                hotspotProfile={hotspotProfile}
                onRegenerateId={regeneratePeerId}
                disabled={sessionRole !== 'idle'}
              />
            </HudFrame>
          )}

          {mobileTab === 'scan' && (
            <HudFrame className="p-3.5" accent="emerald">
              <div className="flex items-center justify-between mb-3 gap-2">
                <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-100">
                  Scan QR Sesi Lokal
                </h2>
                <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                  Koneksi Langsung
                </span>
              </div>
              <QRScannerPanel
                onConnectLocalSession={handleConnectLocalSession}
                isConnecting={isBusyAction}
                connectedPeers={connectedPeers}
                pollingState={pollingState}
                onCancelPolling={cancelOfflinePolling}
                onDisconnectPeer={disconnectPeer}
              />
            </HudFrame>
          )}

          {mobileTab === 'transfer' && (
            <HudFrame
              className="p-3.5 h-full flex flex-col min-h-[380px]"
              accent="gold"
            >
              <TransferWorkspace
                sessionRole={sessionRole}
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
        </div>

        {/* Bottom Ergonomic 4-Column Thumb-Zone Tab Bar */}
        <nav
          aria-label="Navigasi Utama Mobile"
          className="h-14 shrink-0 bg-[#0B1221]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-4 z-30"
        >
          <button
            type="button"
            onClick={() => setMobileTab('master')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'master'
                ? 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <Radio className="w-4 h-4" />
            <span>Master</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('qr')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'qr'
                ? 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <QrCode className="w-4 h-4" />
            <span>QR Lokal</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('scan')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'scan'
                ? 'text-emerald-400 bg-emerald-500/10'
                : 'text-slate-400'
            }`}
          >
            <ScanLine className="w-4 h-4" />
            <span>Scan QR</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('transfer')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              mobileTab === 'transfer'
                ? 'text-amber-400 bg-amber-500/10'
                : 'text-slate-400'
            }`}
          >
            <ArrowLeftRight className="w-4 h-4" />
            <span className="tabular-nums">
              Transfer{activeTransferCount > 0 ? ` (${activeTransferCount})` : ''}
            </span>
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
