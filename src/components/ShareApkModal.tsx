import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, RotateCcw, Share2, X } from 'lucide-react';
import { ApkFolderIcon, HudFrame } from './TacticalEmblems';

interface ShareApkModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const STORAGE_KEY = 'aegis_share_apk_url';

export const ShareApkModal: React.FC<ShareApkModalProps> = ({ isOpen, onClose }) => {
  const defaultOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://aegis-share.vercel.app';

  const [apkUrl, setApkUrl] = useState<string>(() => {
    if (typeof window === 'undefined') return defaultOrigin;
    return localStorage.getItem(STORAGE_KEY) || window.location.origin;
  });
  const [qrUrl, setQrUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const target = apkUrl.trim() || defaultOrigin;
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, target);
    }

    let cancelled = false;
    QRCode.toDataURL(target, {
      width: 260,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#070B14',
        light: '#FFFFFF',
      },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [apkUrl, defaultOrigin, isOpen]);

  if (!isOpen) return null;

  const activeLink = apkUrl.trim() || defaultOrigin;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'AEGIS-SHARE DISKOMLEKAU',
          text: 'Unduh / buka aplikasi transfer file P2P cepat AEGIS-SHARE DISKOMLEKAU:',
          url: activeLink,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    await handleCopy();
    setShareNote('Link disalin ke clipboard (browser tidak mendukung menu Share sistem).');
    setTimeout(() => setShareNote(null), 2600);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-apk-title"
    >
      <HudFrame className="w-full max-w-md p-5 shadow-2xl" accent="gold">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-md bg-[#070B14] border border-amber-500/40 flex items-center justify-center overflow-hidden">
              <ApkFolderIcon className="w-8 h-8" />
            </div>
            <div>
              <h2
                id="share-apk-title"
                className="font-display text-lg font-bold tracking-wide text-amber-400 uppercase"
              >
                Bagikan APK & Aplikasi
              </h2>
              <p className="text-xs text-slate-400">
                Pindai QR untuk membuka atau mengunduh APK di perangkat lain
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
            aria-label="Tutup modal Bagikan APK"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-col items-center gap-4">
          <div className="p-3 bg-white rounded-lg border-2 border-amber-500/50">
            {qrUrl ? (
              <img
                src={qrUrl}
                alt="QR Code Unduh APK / Aplikasi AEGIS-SHARE"
                className="w-44 h-44 object-contain block"
              />
            ) : (
              <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-600 font-mono">
                Membuat QR...
              </div>
            )}
          </div>

          <div className="w-full flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="apk-url-input" className="text-xs font-medium text-slate-300">
                URL Aplikasi / Link Unduh APK
              </label>
              <button
                type="button"
                onClick={() => setApkUrl(defaultOrigin)}
                className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Gunakan URL Aplikasi</span>
              </button>
            </div>
            <input
              id="apk-url-input"
              type="url"
              value={apkUrl}
              onChange={(e) => setApkUrl(e.target.value)}
              placeholder={defaultOrigin}
              className="w-full min-h-[42px] px-3 py-2 rounded-md bg-[#070B14] border border-slate-700 focus:border-amber-500 focus:outline-none font-mono text-xs text-slate-100"
            />
          </div>

          {shareNote && (
            <p className="text-xs text-emerald-400 text-center">{shareNote}</p>
          )}

          <div className="w-full grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[44px] px-4 py-2 rounded-md border border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span className="text-emerald-300">Tersalin</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span>Salin Link</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleNativeShare}
              className="min-h-[44px] px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4" />
              <span>Bagikan</span>
            </button>
          </div>
        </div>
      </HudFrame>
    </div>
  );
};
