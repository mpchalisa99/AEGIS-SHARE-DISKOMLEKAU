import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CameraOff, PlugZap, AlertTriangle } from 'lucide-react';
import { extractTargetPeerId } from '../utils/formatters';

interface QRScannerPanelProps {
  onConnectTarget: (targetId: string) => void;
  isConnecting: boolean;
  isConnected: boolean;
  remotePeerId: string | null;
  onDisconnect: () => void;
}

export const QRScannerPanel: React.FC<QRScannerPanelProps> = ({
  onConnectTarget,
  isConnecting,
  isConnected,
  remotePeerId,
  onDisconnect,
}) => {
  const rawId = useId().replace(/:/g, '');
  const readerElementId = `aegis-qr-reader-${rawId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualId, setManualId] = useState('');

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
          const parsed = extractTargetPeerId(decodedText);
          if (parsed) {
            setManualId(parsed);
            stopScanner();
            onConnectTarget(parsed);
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
    if (!manualId.trim()) return;
    onConnectTarget(manualId.trim());
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Camera Scanner Viewport */}
      <div className="relative rounded-md overflow-hidden bg-[#070B14] border border-slate-800">
        <div
          id={readerElementId}
          className={`w-full ${isScanning ? 'min-h-[210px]' : 'h-0 overflow-hidden'}`}
        />

        {!isScanning && (
          <div className="p-4 flex flex-col items-center justify-center text-center gap-2.5 min-h-[150px]">
            <div className="w-11 h-11 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-slate-200">
                Pindai QR Code Perangkat Tujuan
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Mendukung QR Pairing AEGIS-SHARE atau link auto-connect
              </p>
            </div>
            <button
              type="button"
              onClick={startScanner}
              className="min-h-[42px] px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Aktifkan Kamera</span>
            </button>
          </div>
        )}

        {isScanning && (
          <div className="p-2 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between">
            <span className="text-[11px] text-emerald-400 font-medium">
              Arahkan kamera ke QR Code tujuan
            </span>
            <button
              type="button"
              onClick={stopScanner}
              className="min-h-[36px] px-3 py-1 rounded bg-red-500/15 border border-red-500/40 text-red-300 hover:bg-red-500/25 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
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

      {/* Manual ID Input Fallback */}
      <form onSubmit={handleManualSubmit} className="flex flex-col gap-2">
        <label htmlFor="manual-peer-id" className="text-[11px] font-medium text-slate-400">
          Atau Masukkan ID Tujuan Manual
        </label>
        <div className="flex items-center gap-2">
          <input
            id="manual-peer-id"
            type="text"
            value={manualId}
            onChange={(e) => setManualId(e.target.value.toUpperCase())}
            placeholder="AEGIS-XXXX"
            className="flex-1 min-w-0 min-h-[42px] px-3 py-2 rounded-md bg-[#070B14] border border-slate-700 focus:border-amber-500 focus:outline-none font-mono text-sm text-slate-100 placeholder:text-slate-500 uppercase"
          />
          {isConnected ? (
            <button
              type="button"
              onClick={onDisconnect}
              className="min-h-[42px] px-3.5 py-2 rounded-md bg-red-500/15 border border-red-500/50 hover:bg-red-500/25 text-red-300 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Putuskan
            </button>
          ) : (
            <button
              type="submit"
              disabled={isConnecting || !manualId.trim()}
              className="min-h-[42px] px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <PlugZap className="w-4 h-4" />
              <span>{isConnecting ? 'Menghubungkan...' : 'Hubungkan'}</span>
            </button>
          )}
        </div>
        {isConnected && remotePeerId && (
          <p className="text-[11px] text-emerald-400 font-mono">
            Terhubung dengan {remotePeerId}
          </p>
        )}
      </form>
    </div>
  );
};
