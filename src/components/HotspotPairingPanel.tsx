import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import {
  Camera,
  CameraOff,
  Check,
  Copy,
  ExternalLink,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import { BatchFileItem, ConnectedPeerInfo } from '../types/p2p';
import {
  HotspotProfile,
  HotspotQRPayload,
  buildWifiUri,
  loadHotspotProfile,
  parseHotspotQRString,
  saveHotspotProfile,
} from '../services/hotspotService';
import { HudFrame } from './TacticalEmblems';
import { formatBytes } from '../utils/formatters';

interface HotspotPairingPanelProps {
  localPeerId: string;
  batchFiles: BatchFileItem[];
  connectedPeers: ConnectedPeerInfo[];
  onConnectTarget: (targetId: string) => void;
  onDisconnectPeer: (peerId?: string) => void;
}

export const HotspotPairingPanel: React.FC<HotspotPairingPanelProps> = ({
  localPeerId,
  batchFiles,
  connectedPeers,
  onConnectTarget,
  onDisconnectPeer,
}) => {
  const [profile, setProfile] = useState<HotspotProfile>(() => {
    const p = loadHotspotProfile();
    if (!p.roomToken || p.roomToken === 'AEGIS-HOTSPOT') {
      p.roomToken = localPeerId;
    }
    return p;
  });

  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [txQrDataUrl, setTxQrDataUrl] = useState('');
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [copiedWifiUri, setCopiedWifiUri] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);

  // Receiver scanner state
  const readerId = useRef(`hotspot-scanner-${Math.random().toString(36).slice(2, 6)}`).current;
  const scannerInstanceRef = useRef<Html5Qrcode | null>(null);
  const [isScanningRx, setIsScanningRx] = useState(false);
  const [detectedHotspot, setDetectedHotspot] = useState<HotspotQRPayload | null>(null);
  const [rxStatusMessage, setRxStatusMessage] = useState<string | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Update profile room token if localPeerId changes
  useEffect(() => {
    if (localPeerId && profile.roomToken !== localPeerId) {
      setProfile((prev) => {
        const next = { ...prev, roomToken: localPeerId };
        saveHotspotProfile(next);
        return next;
      });
    }
  }, [localPeerId, profile.roomToken]);

  // Generate TX QR Payload
  useEffect(() => {
    const payload: HotspotQRPayload = {
      protocol: 'AEGIS-HOTSPOT-P2P-V1',
      ssid: profile.ssid || 'AEGIS_AP',
      password: profile.password || '',
      security: profile.password ? 'WPA' : 'nopass',
      localEndpoint: {
        ip: profile.ip || '192.168.43.1',
        port: profile.port || 3000,
        roomToken: profile.roomToken || localPeerId,
      },
      autoSend: true,
      stagedSummary: {
        count: batchFiles.length,
        totalSize: batchFiles.reduce((acc, f) => acc + f.size, 0),
        files: batchFiles.map((f) => ({ name: f.name, size: f.size })),
      },
    };

    const text = JSON.stringify(payload);
    let cancelled = false;

    QRCode.toDataURL(text, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#070B14', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setTxQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setTxQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [batchFiles, localPeerId, profile]);

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    saveHotspotProfile(profile);
    setIsEditingProfile(false);
  };

  const handleCopyPayloadJson = async () => {
    try {
      const payload: HotspotQRPayload = {
        protocol: 'AEGIS-HOTSPOT-P2P-V1',
        ssid: profile.ssid,
        password: profile.password,
        security: profile.password ? 'WPA' : 'nopass',
        localEndpoint: { ip: profile.ip, port: profile.port, roomToken: profile.roomToken },
        autoSend: true,
        stagedSummary: {
          count: batchFiles.length,
          totalSize: batchFiles.reduce((acc, f) => acc + f.size, 0),
          files: batchFiles.map((f) => ({ name: f.name, size: f.size })),
        },
      };
      await navigator.clipboard.writeText(JSON.stringify(payload));
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopyWifiUri = async () => {
    try {
      const uri = buildWifiUri(profile.ssid, profile.password, profile.security);
      await navigator.clipboard.writeText(uri);
      setCopiedWifiUri(true);
      setTimeout(() => setCopiedWifiUri(false), 1800);
    } catch {
      // ignore
    }
  };

  const stopRxScanner = async () => {
    const inst = scannerInstanceRef.current;
    if (inst) {
      try {
        if (inst.isScanning) await inst.stop();
        await inst.clear();
      } catch {
        // ignore
      }
      scannerInstanceRef.current = null;
    }
    setIsScanningRx(false);
  };

  const startRxScanner = async () => {
    setRxStatusMessage(null);
    try {
      await stopRxScanner();
      const qr = new Html5Qrcode(readerId);
      scannerInstanceRef.current = qr;
      setIsScanningRx(true);

      await qr.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 200, height: 200 } },
        (decodedText) => {
          const parsed = parseHotspotQRString(decodedText);
          if (parsed) {
            setDetectedHotspot(parsed);
            stopRxScanner();
            triggerAutoConnectAndPoll(parsed);
          }
        },
        () => {}
      );
    } catch {
      setIsScanningRx(false);
      setRxStatusMessage('Kamera tidak dapat diakses. Gunakan input ID / IP manual.');
    }
  };

  const triggerAutoConnectAndPoll = (hotspot: HotspotQRPayload) => {
    const targetId = hotspot.localEndpoint.roomToken;
    setRxStatusMessage(
      `Hotspot terdeteksi: SSID "${hotspot.ssid}". Menghubungkan ke ${targetId} & Auto-Retry Polling...`
    );
    setIsPolling(true);

    if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);

    let attempts = 0;
    const maxAttempts = 30; // 30 * 500ms = 15 seconds

    const attemptConnect = () => {
      attempts += 1;
      onConnectTarget(targetId);

      const isConn = connectedPeers.some(
        (p) => p.peerId === targetId && p.status === 'connected'
      );
      if (isConn || attempts >= maxAttempts) {
        if (pollingTimerRef.current) {
          clearInterval(pollingTimerRef.current);
          pollingTimerRef.current = null;
        }
        setIsPolling(false);
        if (isConn) {
          setRxStatusMessage(`Berhasil terhubung ke ${targetId}! File otomatis dikirim.`);
          setTimeout(() => setRxStatusMessage(null), 4000);
        } else {
          setRxStatusMessage(
            `Koneksi timeout ke ${targetId}. Pastikan HP penerima sudah terhubung ke Wi-Fi Hotspot "${hotspot.ssid}".`
          );
        }
      }
    };

    attemptConnect();
    pollingTimerRef.current = setInterval(attemptConnect, 500);
  };

  useEffect(() => {
    return () => {
      stopRxScanner();
      if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);
    };
  }, []);

  const activeConnectedCount = connectedPeers.filter((p) => p.status === 'connected').length;

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 overflow-y-auto tactical-scroll pr-1">
      {/* Top Description / Status Banner */}
      <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex flex-col gap-1.5 shrink-0">
        <div className="flex items-center justify-between font-semibold">
          <span className="flex items-center gap-1.5 uppercase font-display tracking-wider">
            <Radio className="w-4 h-4 text-amber-400" />
            Hotspot P2P Auto-Send Mode
          </span>
          <span className="font-mono text-[11px] text-emerald-400">
            {activeConnectedCount > 0 ? `${activeConnectedCount} HP Aktif` : 'Siap Siaga'}
          </span>
        </div>
        <p className="text-slate-300">
          Pilih file terlebih dahulu di tab Transfer, lalu tampilkan QR Hotspot ini. Penerima cukup scan untuk otomatis connect Wi-Fi Hotspot &amp; terima file tanpa internet!
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* KOLOM KIRI: Hotspot TX QR & Staged Summary */}
        <HudFrame className="p-4 flex flex-col items-center gap-3" accent="gold">
          <div className="flex items-center justify-between w-full pb-2.5 border-b border-slate-800">
            <h3 className="font-display text-sm font-bold tracking-wide text-amber-400 uppercase">
              QR Hotspot &amp; Auto-Send TX
            </h3>
            <button
              type="button"
              onClick={() => setIsEditingProfile((prev) => !prev)}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
            >
              {isEditingProfile ? 'Tutup Konfigurasi' : 'Atur Hotspot & IP'}
            </button>
          </div>

          {isEditingProfile && (
            <form onSubmit={handleSaveProfile} className="w-full flex flex-col gap-2.5 p-3 rounded-md bg-[#070B14] border border-slate-800">
              <span className="text-xs font-semibold text-amber-300">Konfigurasi Hotspot AP / LAN</span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">SSID Hotspot</label>
                  <input
                    type="text"
                    value={profile.ssid}
                    onChange={(e) => setProfile({ ...profile, ssid: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    placeholder="Nama Hotspot HP"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Password Wi-Fi</label>
                  <input
                    type="text"
                    value={profile.password}
                    onChange={(e) => setProfile({ ...profile, password: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    placeholder="Kosongkan jika bebas"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">IP Gateway / Local IP</label>
                  <input
                    type="text"
                    value={profile.ip}
                    onChange={(e) => setProfile({ ...profile, ip: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-slate-100"
                    placeholder="192.168.43.1"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Port Signaling</label>
                  <input
                    type="number"
                    value={profile.port}
                    onChange={(e) => setProfile({ ...profile, port: Number(e.target.value) || 3000 })}
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full min-h-[36px] mt-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Simpan Hotspot &amp; Perbarui QR
              </button>
            </form>
          )}

          <div className="relative p-2.5 bg-white rounded-lg shadow-inner border-2 border-amber-500/50">
            {txQrDataUrl ? (
              <img
                src={txQrDataUrl}
                alt="QR Hotspot Auto-Send"
                className="w-40 h-40 sm:w-44 sm:h-44 object-contain block"
              />
            ) : (
              <div className="w-40 h-40 flex items-center justify-center text-xs text-slate-600 font-mono">
                Memuat QR...
              </div>
            )}
          </div>

          <div className="w-full flex flex-col gap-2 text-xs">
            <div className="p-2 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-400 block">SSID Hotspot Aktif</span>
                <span className="font-mono font-bold text-amber-300">{profile.ssid}</span>
              </div>
              {profile.password && (
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(profile.password);
                    setCopiedPassword(true);
                    setTimeout(() => setCopiedPassword(false), 1500);
                  }}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  {copiedPassword ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedPassword ? 'Password Tersalin' : 'Salin Pass'}</span>
                </button>
              )}
            </div>

            <div className="p-2 rounded bg-[#070B14] border border-slate-800">
              <span className="text-[10px] text-slate-400 block">Paket File Siap Auto-Send</span>
              <span className="font-semibold text-slate-100">
                {batchFiles.length > 0
                  ? `${batchFiles.length} file (${formatBytes(batchFiles.reduce((acc, f) => acc + f.size, 0))})`
                  : 'Belum ada file dipilih (Pilih file di tab Transfer)'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleCopyPayloadJson}
                className="min-h-[38px] px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedPayload ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedPayload ? 'JSON Tersalin' : 'Salin Payload JSON'}</span>
              </button>
              <button
                type="button"
                onClick={handleCopyWifiUri}
                className="min-h-[38px] px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedWifiUri ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Wifi className="w-3.5 h-3.5" />}
                <span>{copiedWifiUri ? 'WiFi URI Tersalin' : 'Salin WiFi URI'}</span>
              </button>
            </div>
          </div>
        </HudFrame>

        {/* KOLOM KANAN: Penerima Scan QR Hotspot & Auto-Connect */}
        <HudFrame className="p-4 flex flex-col gap-3" accent="emerald">
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
            <h3 className="font-display text-sm font-bold tracking-wide text-emerald-400 uppercase">
              Penerima: Scan Hotspot QR &amp; Auto-Connect
            </h3>
          </div>

          <div className="relative rounded-md overflow-hidden bg-[#070B14] border border-slate-800">
            <div id={readerId} className={`w-full ${isScanningRx ? 'min-h-[190px]' : 'h-0 overflow-hidden'}`} />

            {!isScanningRx && (
              <div className="p-4 flex flex-col items-center justify-center text-center gap-2.5 min-h-[140px]">
                <div className="w-10 h-10 rounded-lg bg-emerald-500/10 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs font-medium text-slate-200">Pindai QR Hotspot Pengirim</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Otomatis mengenali SSID hotspot &amp; mulai auto-retry polling
                  </p>
                </div>
                <button
                  type="button"
                  onClick={startRxScanner}
                  className="min-h-[40px] px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Aktifkan Kamera Scan Hotspot</span>
                </button>
              </div>
            )}

            {isScanningRx && (
              <div className="p-2 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between">
                <span className="text-[11px] text-emerald-400 font-medium">Arahkan ke QR Hotspot Pengirim</span>
                <button
                  type="button"
                  onClick={stopRxScanner}
                  className="min-h-[34px] px-3 py-1 rounded bg-red-500/15 text-red-300 text-xs flex items-center gap-1 cursor-pointer"
                >
                  <CameraOff className="w-3.5 h-3.5" />
                  <span>Tutup</span>
                </button>
              </div>
            )}
          </div>

          {detectedHotspot && (
            <div className="p-3 rounded-md bg-[#070B14] border border-emerald-500/40 flex flex-col gap-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  Jalur Hotspot Terdeteksi
                </span>
                <button
                  type="button"
                  onClick={() => setDetectedHotspot(null)}
                  className="text-slate-400 hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="p-2 rounded bg-slate-900">
                  <span className="text-[10px] text-slate-400 block">SSID Hotspot</span>
                  <span className="text-amber-300 font-bold">{detectedHotspot.ssid}</span>
                </div>
                <div className="p-2 rounded bg-slate-900">
                  <span className="text-[10px] text-slate-400 block">Password</span>
                  <span className="text-slate-100">{detectedHotspot.password || '(Tanpa Password)'}</span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(detectedHotspot.password || '');
                    alert('Password hotspot disalin! Buka Pengaturan Wi-Fi HP Anda untuk menyambung.');
                  }}
                  className="flex-1 min-h-[38px] px-3 py-1.5 rounded bg-amber-500 text-slate-950 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Salin Password Wi-Fi</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerAutoConnectAndPoll(detectedHotspot)}
                  disabled={isPolling}
                  className="flex-1 min-h-[38px] px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isPolling ? 'animate-spin' : ''}`} />
                  <span>{isPolling ? 'Polling Konek...' : 'Mulai Auto-Konek'}</span>
                </button>
              </div>
            </div>
          )}

          {rxStatusMessage && (
            <div className="p-2.5 rounded-md bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-300">
              {rxStatusMessage}
            </div>
          )}

          <div className="p-2.5 rounded bg-[#070B14]/80 border border-slate-800 text-[11px] text-slate-400 space-y-1">
            <span className="font-semibold text-slate-300 block">Panduan Cepat Hotspot:</span>
            <p>1. Pengirim menyalakan Hotspot Wi-Fi HP dan memilih file di tab Transfer.</p>
            <p>2. Penerima buka tab Hotspot &amp; Scan QR Hotspot pengirim.</p>
            <p>3. Konek Wi-Fi Hotspot pengirim (gunakan tombol salin password).</p>
            <p>4. Aplikasi otomatis melakukan polling dan file langsung terkirim otomatis (`autoSend`).</p>
          </div>
        </HudFrame>
      </div>
    </div>
  );
};
