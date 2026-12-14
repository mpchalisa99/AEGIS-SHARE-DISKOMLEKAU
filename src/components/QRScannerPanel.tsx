import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import {
  ConnectedPeerInfo,
  LocalSessionQRPayload,
  OfflinePollingState,
} from '../types/p2p';
import { parseLocalSessionQRString } from '../services/localOfflineTransferService';

interface QRScannerPanelProps {
  onConnectLocalSession: (session: LocalSessionQRPayload) => void;
  isConnecting: boolean;
  connectedPeers: ConnectedPeerInfo[];
  pollingState: OfflinePollingState;
  onCancelPolling: () => void;
  onDisconnectPeer: (peerId?: string) => void;
}

export const QRScannerPanel: React.FC<QRScannerPanelProps> = ({
  onConnectLocalSession,
  connectedPeers,
  pollingState,
  onCancelPolling,
}) => {
  const rawId = useId().replace(/:/g, '');
  const readerElementId = `aegis-qr-reader-${rawId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scanLockRef = useRef<boolean>(false);

  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectedSession, setDetectedSession] =
    useState<LocalSessionQRPayload | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const stopScanner = async () => {
    const instance = scannerRef.current;
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        await instance.clear();
      } catch {
        // Ignore cleanup errors
      }
      scannerRef.current = null;
    }
    setIsScanning(false);
  };

  const handleSessionResolved = (session: LocalSessionQRPayload) => {
    setManualError(null);
    setDetectedSession(session);
    onConnectLocalSession(session);
  };

  const startScanner = async () => {
    setCameraError(null);
    setManualError(null);
    scanLockRef.current = false;

    try {
      await stopScanner();
      const html5QrCode = new Html5Qrcode(readerElementId);
      scannerRef.current = html5QrCode;
      setIsScanning(true);

      await html5QrCode.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 200, height: 200 },
          aspectRatio: 1.0,
        },
        (decodedText) => {
          if (scanLockRef.current) return;
          const parsed = parseLocalSessionQRString(decodedText);
          if (!parsed) return;

          // Lock & stop camera immediately to prevent double scan
          scanLockRef.current = true;
          stopScanner().finally(() => {
            handleSessionResolved(parsed);
          });
        },
        () => {
          // Ignore per-frame decode misses
        }
      );
    } catch (err) {
      setIsScanning(false);
      const msg =
        err instanceof Error
          ? err.message
          : 'Kamera tidak tersedia atau izin kamera ditolak.';
      setCameraError(
        msg.includes('NotAllowed') || msg.includes('Permission')
          ? 'Izin kamera ditolak. Aktifkan izin kamera atau tempel payload JSON lokal di bawah.'
          : 'Kamera tidak dapat diakses. Gunakan input JSON sesi lokal / ID di bawah.'
      );
    }
  };

  useEffect(() => {
    return () => {
      stopScanner();
    };
  }, []);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseLocalSessionQRString(manualInput);
    if (!parsed) {
      setManualError(
        'Format tidak dikenali. Masukkan ID (AEGIS-XXXX) atau JSON sesi lokal.'
      );
      return;
    }
    setManualInput('');
    handleSessionResolved(parsed);
  };

  const activePeers = connectedPeers.filter((p) => p.status === 'connected');
  const pollPct =
    pollingState.maxAttempts > 0
      ? Math.min(100, Math.round((pollingState.attempt / pollingState.maxAttempts) * 100))
      : 0;

  return (
    <div className="flex flex-col gap-3">
      {/* Camera Scanner Viewport */}
      <div className="relative rounded-md overflow-hidden bg-[#070B14] border border-slate-800">
        <div
          id={readerElementId}
          className={`w-full ${isScanning ? 'min-h-[195px]' : 'h-0 overflow-hidden'}`}
        />

        {!isScanning && (
          <div className="p-4 flex flex-col items-center justify-center text-center gap-2 min-h-[136px]">
            <div className="w-10 h-10 rounded-lg bg-emerald-500/10 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-100">
                Scan QR Sesi Lokal (Tanpa Internet)
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Membaca kunci sesi lokal JSON dan menyambungkan perangkat seketika
              </p>
            </div>
            <button
              type="button"
              onClick={startScanner}
              className="min-h-[42px] px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Aktifkan Kamera</span>
            </button>
          </div>
        )}

        {isScanning && (
          <div className="p-2 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between gap-2">
            <span className="text-[11px] text-emerald-400 font-medium truncate">
              Arahkan ke QR Sesi Lokal pengirim
            </span>
            <button
              type="button"
              onClick={stopScanner}
              className="min-h-[34px] px-3 py-1 rounded bg-red-500/15 border border-red-500/40 text-red-300 hover:bg-red-500/25 text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <CameraOff className="w-3.5 h-3.5" />
              <span>Tutup</span>
            </button>
          </div>
        )}
      </div>

      {cameraError && (
        <div className="flex items-start gap-2 p-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-xs text-red-300">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Detected Local Session Card */}
      {detectedSession && (
        <div className="p-3 rounded-md bg-[#070B14] border border-emerald-500/45 flex flex-col gap-2 text-xs">
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
            <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Sesi Lokal Terdeteksi</span>
            </span>
            <button
              type="button"
              onClick={() => {
                onCancelPolling();
                setDetectedSession(null);
              }}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
              aria-label="Tutup detail sesi lokal"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
            <div className="p-2 rounded bg-slate-900 border border-slate-800 min-w-0">
              <span className="text-[10px] text-slate-400 font-sans block">
                Master / Sesi
              </span>
              <span className="text-amber-300 font-bold block truncate">
                {detectedSession.masterName}
              </span>
              <span className="text-slate-400 block truncate">
                {detectedSession.sessionId}
              </span>
            </div>
            <div className="p-2 rounded bg-slate-900 border border-slate-800 min-w-0">
              <span className="text-[10px] text-slate-400 font-sans block">
                Endpoint Lokal
              </span>
              <span className="text-emerald-300 font-semibold block truncate">
                {detectedSession.endpointId}
              </span>
              <span className="text-slate-400 block truncate">
                {detectedSession.localHint}
              </span>
            </div>
          </div>

          {activePeers.length > 0 ? (
            <div className="flex items-center gap-1.5 text-emerald-300 font-medium pt-1">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Terhubung langsung ke Master lokal.</span>
            </div>
          ) : pollingState.active ? (
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-amber-300">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>
                    Menyambung LAN ({pollingState.attempt}/{pollingState.maxAttempts})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={onCancelPolling}
                  className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  <span>Batal</span>
                </button>
              </div>
              <div className="w-full h-1.5 rounded-sm bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-150"
                  style={{ width: `${pollPct}%` }}
                />
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onConnectLocalSession(detectedSession)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sambungkan Sesi Lokal</span>
            </button>
          )}
        </div>
      )}

      {/* Manual Local Session ID / JSON Paste */}
      <form onSubmit={handleManualSubmit} className="flex flex-col gap-1.5">
        <label
          htmlFor="manual-local-session"
          className="text-[11px] font-medium text-slate-400"
        >
          Input Manual ID Sesi Lokal atau JSON
        </label>
        <div className="flex items-center gap-2">
          <input
            id="manual-local-session"
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder='AEGIS-XXXX atau {"protocol":"AEGIS-LOCAL-SESSION-V1",...}'
            className="flex-1 min-w-0 min-h-[42px] px-3 py-2 rounded-md bg-[#070B14] border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100 placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={!manualInput.trim()}
            className="min-h-[42px] px-3.5 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <PlugZap className="w-4 h-4" />
            <span>Gabung</span>
          </button>
        </div>
        {manualError && <p className="text-[11px] text-red-400">{manualError}</p>}
      </form>
    </div>
  );
};
