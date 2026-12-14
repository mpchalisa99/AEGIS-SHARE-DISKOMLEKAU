import React from 'react';
import {
  CheckCircle2,
  Download,
  FolderOpen,
  QrCode,
  Radio,
  ScanLine,
  Smartphone,
  Square,
  Users,
} from 'lucide-react';
import {
  ConnectedPeerInfo,
  RuntimeEnvironment,
  SessionRole,
} from '../types/p2p';
import { getRuntimeLabel } from '../services/localOfflineTransferService';

interface WifiMasterControlCardProps {
  sessionRole: SessionRole;
  localPeerId: string;
  masterName: string;
  onMasterNameChange: (name: string) => void;
  localHint: string;
  runtimeEnv: RuntimeEnvironment;
  isCapacitorNative: boolean;
  isBusy: boolean;
  connectedPeers: ConnectedPeerInfo[];
  activePanel: 'qr' | 'scan';
  onShowLocalQr: () => void;
  onScanLocalQr: () => void;
  onStartMaster: () => void;
  onJoinMaster: () => void;
  onStopSession: () => void;
  onPickFiles?: () => void;
  onDisconnectPeer: (peerId?: string) => void;
}

export const WifiMasterControlCard: React.FC<WifiMasterControlCardProps> = ({
  sessionRole,
  localPeerId,
  masterName,
  onMasterNameChange,
  localHint,
  runtimeEnv,
  isCapacitorNative,
  isBusy,
  connectedPeers,
  activePanel,
  onShowLocalQr,
  onScanLocalQr,
  onStartMaster,
  onJoinMaster,
  onStopSession,
  onPickFiles,
  onDisconnectPeer,
}) => {
  const activePeers = connectedPeers.filter((p) => p.status === 'connected');

  return (
    <div className="flex flex-col gap-3">
      {/* Identitas Perangkat Lokal */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#070B14] border border-slate-800/90">
        <div className="min-w-0 flex-1">
          <label
            htmlFor="aegis-device-name"
            className="block text-[11px] text-slate-400 mb-0.5"
          >
            Nama Perangkat / Master Lokal
          </label>
          <input
            id="aegis-device-name"
            type="text"
            value={masterName}
            onChange={(e) => onMasterNameChange(e.target.value)}
            disabled={sessionRole !== 'idle'}
            placeholder="DISKOMLEKAU-UNIT"
            className="w-full bg-transparent text-xs sm:text-sm font-mono font-semibold text-amber-400 focus:outline-none disabled:opacity-80 truncate"
          />
        </div>
        <div className="text-right shrink-0">
          <span className="block text-[10px] text-slate-400">Sesi Lokal</span>
          <span className="font-mono text-xs font-bold text-slate-100 tabular-nums">
            {localPeerId}
          </span>
        </div>
      </div>

      {/* Tombol 1-KLIK WI-FI MASTER -> MULTI-CLIENT */}
      <div className="flex flex-col gap-2">
        {sessionRole === 'master' ? (
          <button
            type="button"
            onClick={onStopSession}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-md bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 text-red-200 text-xs font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Square className="w-4 h-4 shrink-0" />
            <span className="truncate">Hentikan Wi-Fi Master ({activePeers.length} Client)</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onStartMaster}
            disabled={isBusy}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Radio className="w-4 h-4 shrink-0" />
            <span className="truncate">1-KLIK WI-FI MASTER (KIRIM KE SEMUA)</span>
          </button>
        )}

        {sessionRole === 'client' ? (
          <button
            type="button"
            onClick={onStopSession}
            className="w-full min-h-[44px] px-4 py-2 rounded-md bg-red-500/15 hover:bg-red-500/25 border border-red-500/45 text-red-200 text-xs font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Square className="w-4 h-4 shrink-0" />
            <span>Keluar dari Sesi Penerima</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onJoinMaster}
            disabled={isBusy}
            className="w-full min-h-[44px] px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span className="truncate">1-KLIK GABUNG &amp; TERIMA</span>
          </button>
        )}
      </div>

      {/* Tombol Aksi QR Sesi Lokal (100% Tanpa Internet) */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onShowLocalQr}
          className={`min-h-[44px] px-2.5 py-2 rounded-md border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            activePanel === 'qr'
              ? 'border-amber-400 bg-amber-500/15 text-amber-300'
              : 'border-slate-700 bg-[#070B14] hover:bg-slate-800/80 text-slate-200'
          }`}
        >
          <QrCode className="w-4 h-4 shrink-0" />
          <span className="truncate">Tampilkan QR Sesi Lokal</span>
        </button>

        <button
          type="button"
          onClick={onScanLocalQr}
          className={`min-h-[44px] px-2.5 py-2 rounded-md border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            activePanel === 'scan'
              ? 'border-emerald-400 bg-emerald-500/15 text-emerald-300'
              : 'border-slate-700 bg-[#070B14] hover:bg-slate-800/80 text-slate-200'
          }`}
        >
          <ScanLine className="w-4 h-4 shrink-0" />
          <span className="truncate">Scan QR Sesi Lokal</span>
        </button>
      </div>

      {/* Status Koneksi Lokal & Jumlah Penerima Real-time */}
      <div className="p-3 rounded-md bg-[#070B14] border border-slate-800/90 flex flex-col gap-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-400 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>
              {sessionRole === 'master'
                ? 'Penerima Terhubung'
                : sessionRole === 'client'
                ? 'Master Terhubung'
                : 'Perangkat Terhubung'}
            </span>
          </span>
          <span
            className={`font-mono font-bold tabular-nums ${
              activePeers.length > 0 ? 'text-emerald-400' : 'text-slate-400'
            }`}
          >
            {activePeers.length} Perangkat
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400 pt-1.5 border-t border-slate-800/80">
          <span className="truncate">{getRuntimeLabel(runtimeEnv)}</span>
          <span className="text-emerald-400 shrink-0 tabular-nums">
            {isCapacitorNative ? 'Plugin AegisWifiMaster' : localHint}
          </span>
        </div>

        {onPickFiles && (
          <button
            type="button"
            onClick={onPickFiles}
            className="w-full min-h-[40px] mt-0.5 px-3 py-2 rounded bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Pilih File untuk Broadcast</span>
          </button>
        )}

        {connectedPeers.length > 0 && (
          <div className="flex flex-col gap-1.5 max-h-28 overflow-y-auto tactical-scroll pt-1 border-t border-slate-800/80">
            {connectedPeers.map((peer) => (
              <div
                key={peer.peerId}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-900/90 border border-slate-800 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Smartphone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-slate-100 block truncate">
                      {peer.name || peer.peerId}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                      <span>
                        {peer.peerId} ·{' '}
                        {peer.transport === 'capacitor-master'
                          ? 'APK Native'
                          : peer.transport === 'local-ws'
                          ? 'Wi-Fi LAN'
                          : 'Bus Lokal'}
                      </span>
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDisconnectPeer(peer.peerId)}
                  className="px-2 py-1 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
                >
                  Putus
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
