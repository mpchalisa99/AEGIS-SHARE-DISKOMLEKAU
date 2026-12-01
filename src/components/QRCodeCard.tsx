import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Link2, RefreshCw } from 'lucide-react';
import { buildPairingUrl } from '../utils/formatters';

interface QRCodeCardProps {
  peerId: string;
  onRegenerateId: () => void;
  disabled?: boolean;
}

export const QRCodeCard: React.FC<QRCodeCardProps> = ({
  peerId,
  onRegenerateId,
  disabled = false,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const pairingUrl = buildPairingUrl(peerId);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(pairingUrl || peerId, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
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
  }, [pairingUrl, peerId]);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(peerId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(pairingUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="relative p-2.5 bg-white rounded-lg shadow-inner border-2 border-amber-500/40">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt={`QR Code Pairing untuk ${peerId}`}
            className="w-36 h-36 sm:w-40 sm:h-40 lg:w-44 lg:h-44 object-contain block"
          />
        ) : (
          <div className="w-36 h-36 sm:w-40 sm:h-40 flex items-center justify-center bg-slate-100 text-slate-600 text-xs font-mono">
            Memuat QR...
          </div>
        )}
      </div>

      <div className="w-full flex flex-col items-center gap-2">
        <div className="flex items-center justify-between w-full px-3 py-2 bg-[#070B14] border border-slate-800 rounded-md">
          <div className="min-w-0">
            <span className="block text-[11px] text-slate-400">ID Perangkat Anda</span>
            <span className="font-mono text-base sm:text-lg font-bold tracking-wider text-amber-400 tabular-nums">
              {peerId}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyId}
              className="min-h-[40px] min-w-[40px] px-2.5 py-1.5 rounded bg-slate-800/90 hover:bg-slate-700 text-slate-100 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
              title="Salin ID Perangkat"
            >
              {copiedId ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Tersalin</span>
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
              title="Buat ID Baru"
              aria-label="Buat ID Perangkat Baru"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyLink}
          className="w-full min-h-[42px] px-3 py-2 rounded-md border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
        >
          {copiedLink ? (
            <>
              <Check className="w-4 h-4 text-emerald-400" />
              <span className="text-emerald-300">Link Auto-Connect Tersalin</span>
            </>
          ) : (
            <>
              <Link2 className="w-4 h-4" />
              <span>Salin Link Pairing Otomatis</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
