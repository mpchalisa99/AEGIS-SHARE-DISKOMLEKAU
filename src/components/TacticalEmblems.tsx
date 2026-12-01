import React from 'react';

export const TniAuEmblem: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <img
    src="/assets/aistudio/swabhuwanapaksa_954409ac.jpg"
    alt="Emblem TNI AU Swa Bhuwana Paksa"
    className={`${className} rounded-full object-cover border border-amber-500/50 bg-black shrink-0`}
  />
);

export const AegisShieldEmblem: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <img
    src="/assets/aistudio/1794622160588_bf320b0e-picsay__1__166e4b0f.png"
    alt="Emblem DISKOMLEKAU"
    className={`${className} rounded-full object-cover border border-amber-500/50 bg-[#050811] shrink-0`}
  />
);

export const ApkFolderIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <span className={`inline-flex items-center justify-center overflow-hidden rounded bg-[#070B14] shrink-0 ${className}`}>
    <img
      src="/assets/aistudio/1796147182749_388d591b.png"
      alt="Ikon APK"
      className="w-full h-full object-cover scale-[1.38]"
    />
  </span>
);

interface HudFrameProps {
  children: React.ReactNode;
  className?: string;
  accent?: 'gold' | 'emerald' | 'red' | 'slate';
}

export const HudFrame: React.FC<HudFrameProps> = ({
  children,
  className = '',
  accent = 'gold',
}) => {
  const bracketColor =
    accent === 'emerald'
      ? 'border-emerald-400/70'
      : accent === 'red'
      ? 'border-red-500/75'
      : accent === 'slate'
      ? 'border-slate-500/60'
      : 'border-amber-400/70';

  return (
    <div
      className={`relative bg-[#0B1221]/95 border border-slate-800/90 rounded-lg ${className}`}
    >
      {/* Tactical HUD Corner Brackets */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -top-px -left-px w-2.5 h-2.5 border-t-2 border-l-2 rounded-tl-[2px] ${bracketColor}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -top-px -right-px w-2.5 h-2.5 border-t-2 border-r-2 rounded-tr-[2px] ${bracketColor}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-px -left-px w-2.5 h-2.5 border-b-2 border-l-2 rounded-bl-[2px] ${bracketColor}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-px -right-px w-2.5 h-2.5 border-b-2 border-r-2 rounded-br-[2px] ${bracketColor}`}
      />
      {children}
    </div>
  );
};
