import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  PlugZap,
  Repeat,
  Smartphone,
  X,
} from 'lucide-react';
import { ConnectedPeerInfo, HotspotQRPayload } from '../types/p2p';
import { extractTargetPeerId } from '../utils/formatters';
import { parseHotspotQRString } from '../services/localOfflineTransferService';

interface QRScannerPanelProps {
  onConnectTarget: (targetId: string) => void;
  onHotspotQrDetected?: (payload: HotspotQRPayload) => void;
  isConnecting: boolean;
  connectedPeers: ConnectedPeerInfo[];
  onDisconnectPeer: (peerId?: string) => void;
}

export const QRScannerPanel: React.FC<QRScannerPanelProps> = ({
  onConnectTarget,
  onHotspotQrDetected,
  connectedPeers,
  onDisconnectPeer,
}) => {
  const rawId = useId().replace(/:/g, '');
  const readerElementId = `aegis-qr-reader-${rawId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const continuousModeRef = useRef<boolean>(true);
  const lastScannedRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });
  const hotspotLockRef = useRef<boolean>(false);

  const [isScanning, setIsScanning] = useState(false);
  const [continuousMode, setContinuousMode] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [manualId, setManualId] = useState('');

  continuousModeRef.current = continuousMode;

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

  const startScanner = async () => {
    setCameraError(null);
    setScanFeedback(null);
    hotspotLockRef.current = false;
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
          if (hotspotLockRef.current) return;

          // If a Hotspot P2P V1 QR is scanned here, stop camera immediately & hand off to Offline Mode
          const hotspotPayload = parseHotspotQRString(decodedText);
          if (hotspotPayload && onHotspotQrDetected) {
            hotspotLockRef.current = true;
            stopScanner().finally(() => {
              onHotspotQrDetected(hotspotPayload);
            });
            return;
          }

          const parsed = extractTargetPeerId(decodedText);
          if (!parsed) return;

          const now = Date.now();
          if (
            lastScannedRef.current.id === parsed &&
            now - lastScannedRef.current.at < 2500
          ) {
            return;
          }
          lastScannedRef.current = { id: parsed, at: now };

          setManualId(parsed);
          onConnectTarget(parsed);

          if (continuousModeRef.current) {
            setScanFeedback(
              `Menghubungkan ${parsed} — arahkan ke HP berikutnya atau tutup kamera.`
            );
          } else {
            stopScanner();
          }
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
          ? 'Izin kamera ditolak. Aktifkan izin kamera atau masukkan ID manual di bawah.'
          : 'Kamera tidak dapat diakses di perangkat ini. Gunakan input ID manual.'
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
    const raw = manualId.trim();
    if (!raw) return;

    const hotspotPayload = parseHotspotQRString(raw);
    if (hotspotPayload && onHotspotQrDetected) {
      onHotspotQrDetected(hotspotPayload);
      setManualId('');
      return;
    }

    onConnectTarget(raw);
    setManualId('');
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Multi-Scan Mode Toggle */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#070B14] border border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          <Repeat className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="text-[11px] font-medium text-slate-200 truncate">
            Mode Scan Beruntun (Banyak HP)
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={continuousMode}
          onClick={() => setContinuousMode((prev) => !prev)}
          className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            continuousMode
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
              : 'bg-slate-800 text-slate-400 border border-slate-700'
          }`}
        >
          {continuousMode ? 'Aktif' : 'Sekali Scan'}
        </button>
      </div>

      {/* Camera Scanner Viewport */}
      <div className="relative rounded-md overflow-hidden bg-[#070B14] border border-slate-800">
        <div
          id={readerElementId}
          className={`w-full ${isScanning ? 'min-h-[195px]' : 'h-0 overflow-hidden'}`}
        />

        {!isScanning && (
          <div className="p-4 flex flex-col items-center justify-center text-center gap-2 min-h-[136px]">
            <div className="w-10 h-10 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-200">
                Pindai QR Banyak HP Secara Bergantian
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Mendukung QR P2P maupun QR Hotspot (otomatis beralih ke mode offline)
              </p>
            </div>
            <button
              type="button"
              onClick={startScanner}
              className="min-h-[40px] px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Aktifkan Kamera</span>
            </button>
          </div>
        )}

        {isScanning && (
          <div className="p-2 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between gap-2">
            <span className="text-[11px] text-emerald-400 font-medium truncate">
              {continuousMode
                ? 'Scan bergantian aktif · arahkan ke QR HP'
                : 'Arahkan kamera ke QR Code tujuan'}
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

      {scanFeedback && (
        <div className="flex items-start gap-2 p-2.5 rounded-md bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
          <span className="flex-1">{scanFeedback}</span>
          <button
            type="button"
            onClick={() => setScanFeedback(null)}
            className="text-emerald-400 hover:text-emerald-200 cursor-pointer"
            aria-label="Tutup notifikasi scan"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {cameraError && (
        <div className="flex items-start gap-2 p-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-xs text-red-300">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Manual ID Input Fallback */}
      <form onSubmit={handleManualSubmit} className="flex flex-col gap-1.5">
        <label htmlFor="manual-peer-id" className="text-[11px] font-medium text-slate-400">
          Tambah Perangkat Tujuan Manual (ID / Link)
        </label>
        <div className="flex items-center gap-2">
          <input
            id="manual-peer-id"
            type="text"
            value={manualId}
            onChange={(e) => setManualId(e.target.value)}
            placeholder="AEGIS-XXXX"
            className="flex-1 min-w-0 min-h-[42px] px-3 py-2 rounded-md bg-[#070B14] border border-slate-700 focus:border-amber-500 focus:outline-none font-mono text-sm text-slate-100 placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={!manualId.trim()}
            className="min-h-[42px] px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <PlugZap className="w-4 h-4" />
            <span>Tambah</span>
          </button>
        </div>
      </form>

      {/* Connected Devices List */}
      {connectedPeers.length > 0 && (
        <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-800/80">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-emerald-400">
              Perangkat Terhubung ({connectedPeers.length})
            </span>
            {connectedPeers.length > 1 && (
              <button
                type="button"
                onClick={() => onDisconnectPeer()}
                className="text-red-300 hover:text-red-200 underline cursor-pointer"
              >
                Putus Semua
              </button>
            )}
          </div>
          <div className="flex flex-col gap-1.5 max-h-28 overflow-y-auto tactical-scroll">
            {connectedPeers.map((peer) => (
              <div
                key={peer.peerId}
                className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#070B14] border border-slate-800 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Smartphone
                    className={`w-3.5 h-3.5 shrink-0 ${
                      peer.status === 'connected' ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  />
                  <span className="font-mono font-semibold text-slate-100 truncate">
                    {peer.peerId}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                    {peer.status !== 'connected'
                      ? 'Menghubungkan'
                      : peer.routeType === 'lan'
                      ? 'LAN Lokal'
                      : peer.routeType === 'hotspot-ws' || peer.routeType === 'capacitor-native'
                      ? 'Hotspot'
                      : peer.routeType === 'wan'
                      ? 'Internet'
                      : 'Aktif'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onDisconnectPeer(peer.peerId)}
                  className="px-2 py-0.5 rounded bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 text-[11px] cursor-pointer shrink-0"
                >
                  Putus
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
