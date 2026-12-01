import React, { useState } from 'react';
import { CheckCircle2, Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { HudFrame } from './TacticalEmblems';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`min-h-[40px] rounded-md border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
        title="Instal AEGIS-SHARE sebagai Aplikasi PWA"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Instal' : 'Instal PWA'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
        >
          <HudFrame className="w-full max-w-sm p-5 shadow-2xl" accent="emerald">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <h3
                id="pwa-guide-title"
                className="font-display text-lg font-bold text-emerald-400 uppercase tracking-wide"
              >
                Instal AEGIS-SHARE (PWA)
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="min-h-[38px] min-w-[38px] rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
                aria-label="Tutup panduan instalasi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-3.5 text-xs text-slate-300 space-y-3">
              {isIOS ? (
                <div className="space-y-2">
                  <p className="text-slate-200 font-medium">
                    Panduan Instalasi iPhone / iPad (Safari):
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
                    <li>
                      Ketuk tombol <strong className="text-amber-400 inline-flex items-center gap-1"><Share className="w-3.5 h-3.5 inline" /> Bagikan (Share)</strong> di bilah Safari.
                    </li>
                    <li>
                      Gulir ke bawah dan pilih <strong className="text-amber-400">Tambah ke Layar Utama (Add to Home Screen)</strong>.
                    </li>
                    <li>
                      Ketuk <strong className="text-emerald-400">Tambah</strong> untuk menjalankan dalam mode layar penuh.
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-slate-200 font-medium">
                    Panduan Instalasi Android / Desktop:
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
                    <li>
                      Buka menu browser (<strong className="text-amber-400">⋮</strong> di Chrome/Edge Android atau ikon instal di bilah alamat Desktop).
                    </li>
                    <li>
                      Pilih <strong className="text-amber-400">Instal Aplikasi / Tambahkan ke Layar Utama</strong>.
                    </li>
                    <li>
                      Setelah terinstal, AEGIS-SHARE otomatis muncul di daftar aplikasi dan mendukung fitur <strong className="text-emerald-400">Share Target</strong> Android.
                    </li>
                  </ol>
                </div>
              )}

              <div className="p-2.5 rounded bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Service Worker & Manifest PWA aktif dan siap digunakan offline.</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full min-h-[42px] rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold cursor-pointer"
            >
              Tutup
            </button>
          </HudFrame>
        </div>
      )}
    </>
  );
};
