import React from 'react';
import { Globe, Wifi } from 'lucide-react';
import { OperationalMode } from '../types/p2p';

interface ModeSelectorProps {
  mode: OperationalMode;
  onChange: (mode: OperationalMode) => void;
  compact?: boolean;
}

export const ModeSelector: React.FC<ModeSelectorProps> = ({
  mode,
  onChange,
  compact = false,
}) => {
  return (
    <div
      role="tablist"
      aria-label="Pemilih Mode Operasional"
      className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#070B14] border border-slate-800/95 w-full shrink-0"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'online'}
        onClick={() => onChange('online')}
        className={`rounded-md flex items-center justify-center gap-2 transition-colors cursor-pointer min-w-0 ${
          compact ? 'min-h-[40px] px-2 py-1.5' : 'min-h-[46px] px-3 py-2'
        } ${
          mode === 'online'
            ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
            : 'text-slate-300 hover:bg-slate-900/90 hover:text-white'
        }`}
      >
        <Globe className={`shrink-0 ${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'}`} />
        <div className="min-w-0 text-left leading-tight">
          <span className={`block truncate whitespace-nowrap ${compact ? 'text-[11px] font-bold' : 'text-xs font-bold'}`}>
            Dengan Internet
          </span>
          {!compact && (
            <span
              className={`block text-[10px] truncate whitespace-nowrap ${
                mode === 'online' ? 'text-slate-900/80 font-medium' : 'text-slate-400'
              }`}
            >
              WebRTC P2P · LAN/WAN
            </span>
          )}
        </div>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={mode === 'offline'}
        onClick={() => onChange('offline')}
        className={`rounded-md flex items-center justify-center gap-2 transition-colors cursor-pointer min-w-0 ${
          compact ? 'min-h-[40px] px-2 py-1.5' : 'min-h-[46px] px-3 py-2'
        } ${
          mode === 'offline'
            ? 'bg-emerald-500 text-slate-950 font-bold shadow-sm'
            : 'text-slate-300 hover:bg-slate-900/90 hover:text-white'
        }`}
      >
        <Wifi className={`shrink-0 ${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'}`} />
        <div className="min-w-0 text-left leading-tight">
          <span className={`block truncate whitespace-nowrap ${compact ? 'text-[11px] font-bold' : 'text-xs font-bold'}`}>
            Tanpa Internet
          </span>
          {!compact && (
            <span
              className={`block text-[10px] truncate whitespace-nowrap ${
                mode === 'offline' ? 'text-slate-900/80 font-medium' : 'text-slate-400'
              }`}
            >
              Offline LAN · Hotspot
            </span>
          )}
        </div>
      </button>
    </div>
  );
};
