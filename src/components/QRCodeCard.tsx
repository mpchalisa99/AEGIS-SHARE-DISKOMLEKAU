import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, RefreshCw, ShieldCheck, Wifi } from 'lucide-react';
import { HotspotProfile, LocalSessionQRPayload } from '../types/p2p';
import { buildWifiUri } from '../services/localOfflineTransferService';

interface QRCodeCardProps {
  sessionPayload: LocalSessionQRPayload;
  hotspotProfile: HotspotProfile;
  onRegenerateId: () => void;
  disabled?: boolean;
}

export const QRCodeCard: React.FC<QRCodeCardProps> = ({
  sessionPayload,
  hotspotProfile,
  onRegenerateId,
  disabled = false,
}) => {
  const [qrMode, setQrMode] = useState<'session' | 'wifi'>('session');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedId, setCopiedId] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  // Pure 100% offline JSON payload (NEVER contains internet http/https URLs)
  const localSessionJson = useMemo(
    () => JSON.stringify(sessionPayload),
    [sessionPayload]
  );

  const wifiUri = useMemo(
    () =>
      buildWifiUri(
        hotspotProfile.ssid,
        hotspotProfile.password,
        hotspotProfile.security
      ),
    [hotspotProfile.password, hotspotProfile.security, hotspotProfile.ssid]
  );

  useEffect(() => {
    let cancelled = false;
    const content = qrMode === 'session' ? localSessionJson : wifiUri;

    QRCode.toDataURL(content, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: qrMode === 'session' ? 'L' : 'M',
      color: {
        dark: '#070B14',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [localSessionJson, qrMode, wifiUri]);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(sessionPayload.sessionId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(localSessionJson);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex flex-col items-center gap-3">
      {/* Pure Local QR Mode Switch */}
      <div className="w-full grid grid-cols-2 gap-1 p-1 rounded-md bg-[#070B14] border border-slate-800 text-[11px]">
        <button
          type="button"
          onClick={() => setQrMode('session')}
          className={`min-h-[34px] px-2 py-1 rounded font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            qrMode === 'session'
              ? 'bg-amber-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>QR Sesi Lokal</span>
        </button>
        <button
          type="button"
          onClick={() => setQrMode('wifi')}
          className={`min-h-[34px] px-2 py-1 rounded font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            qrMode === 'wifi'
              ? 'bg-emerald-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Wifi className="w-3.5 h-3.5 shrink-0" />
          <span>QR Wi-Fi Lokal</span>
        </button>
      </div>

      {/* QR Canvas */}
      <div className="relative p-2.5 bg-white rounded-lg shadow-inner border-2 border-amber-500/45">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt={`QR Sesi Lokal ${sessionPayload.sessionId}`}
            className="w-36 h-36 sm:w-40 sm:h-40 lg:w-44 lg:h-44 object-contain block"
          />
        ) : (
          <div className="w-36 h-36 sm:w-40 sm:h-40 flex items-center justify-center bg-slate-100 text-slate-600 text-xs font-mono">
            Memuat QR...
          </div>
        )}
      </div>

      {/* Kunci Perkenalan Sesi Lokal Metadata */}
      <div className="w-full flex flex-col gap-2">
        <div className="flex items-center justify-between w-full px-3 py-2 bg-[#070B14] border border-slate-800 rounded-md gap-2">
          <div className="min-w-0">
            <span className="block text-[11px] text-slate-400">
              Kunci Sesi Lokal (100% Tanpa Internet)
            </span>
            <span className="font-mono text-base sm:text-lg font-bold tracking-wider text-amber-400 tabular-nums block truncate">
              {sessionPayload.sessionId}
            </span>
            <span className="font-mono text-[10px] text-slate-400 block truncate">
              {sessionPayload.masterName} · {sessionPayload.localHint}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyId}
              className="min-h-[40px] min-w-[40px] px-2.5 py-1.5 rounded bg-slate-800/90 hover:bg-slate-700 text-slate-100 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
              title="Salin ID Sesi"
            >
              {copiedId ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Disalin</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-amber-400" />
                  <span>Salin ID</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onRegenerateId}
              disabled={disabled}
              className="min-h-[40px] min-w-[40px] p-2 rounded bg-slate-800/60 hover:bg-slate-700 disabled:opacity-40 text-slate-300 transition-colors cursor-pointer"
              title="Buat ID Sesi Baru"
              aria-label="Buat ID Sesi Lokal Baru"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyJson}
          className="w-full min-h-[40px] px-3 py-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
        >
          {copiedJson ? (
            <>
              <Check className="w-4 h-4 text-emerald-400" />
              <span>Payload JSON Sesi Lokal Disalin</span>
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" />
              <span>Salin Kunci JSON Sesi Lokal</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
