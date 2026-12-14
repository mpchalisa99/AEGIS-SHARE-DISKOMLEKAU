import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Check,
  Copy,
  FolderPlus,
  Link2,
  Loader2,
  Radar,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Square,
  Wifi,
  X,
} from 'lucide-react';
import {
  BatchFileItem,
  HotspotProfile,
  HotspotQRPayload,
  OfflinePollingState,
  RuntimeEnvironment,
  WifiSecurityType,
} from '../types/p2p';
import {
  buildHotspotQRPayload,
  buildHotspotShareUrl,
  buildWifiUri,
  connectWifiBridge,
  detectLocalIpAddress,
  getRuntimeLabel,
  loadHotspotProfile,
  parseHotspotQRString,
  saveHotspotProfile,
} from '../services/localOfflineTransferService';
import { formatBytes } from '../utils/formatters';

export type HotspotSubTab = 'tx' | 'rx';

interface HotspotPairingPanelProps {
  localPeerId: string;
  runtimeEnv: RuntimeEnvironment;
  batchFiles: BatchFileItem[];
  pollingState: OfflinePollingState;
  nativeHostStatus: { active: boolean; message?: string };
  detectedHotspot: HotspotQRPayload | null;
  onDetectedHotspotChange: (payload: HotspotQRPayload | null) => void;
  onStartPollingConnect: (payload: HotspotQRPayload) => void;
  onCancelPolling: () => void;
  onToggleNativeHost: (profile: HotspotProfile) => void;
  onQueueFiles: (files: File[]) => void;
  forcedTab?: HotspotSubTab;
  showSubTabBar?: boolean;
}

export const HotspotPairingPanel: React.FC<HotspotPairingPanelProps> = ({
  localPeerId,
  runtimeEnv,
  batchFiles,
  pollingState,
  nativeHostStatus,
  detectedHotspot,
  onDetectedHotspotChange,
  onStartPollingConnect,
  onCancelPolling,
  onToggleNativeHost,
  onQueueFiles,
  forcedTab,
  showSubTabBar = true,
}) => {
  const [internalTab, setInternalTab] = useState<HotspotSubTab>('tx');
  const activeTab = forcedTab ?? internalTab;

  const [profile, setProfile] = useState<HotspotProfile>(() =>
    loadHotspotProfile(localPeerId)
  );
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [isDetectingIp, setIsDetectingIp] = useState(false);
  const [ipDetectNote, setIpDetectNote] = useState<string | null>(null);
  const [qrMode, setQrMode] = useState<'json' | 'wifi'>('json');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // RX Scanner states
  const rawId = useId().replace(/:/g, '');
  const readerElementId = `aegis-hotspot-reader-${rawId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scanLockRef = useRef<boolean>(false);
  const filePickerRef = useRef<HTMLInputElement | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualPayloadInput, setManualPayloadInput] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [bridgeFeedback, setBridgeFeedback] = useState<string | null>(null);

  // Keep roomToken synchronized if user regenerates localPeerId
  useEffect(() => {
    if (!localPeerId) return;
    setProfile((prev) => {
      if (prev.roomToken === localPeerId) return prev;
      const updated = { ...prev, roomToken: localPeerId };
      saveHotspotProfile(updated);
      return updated;
    });
  }, [localPeerId]);

  const txPayload = useMemo(
    () => buildHotspotQRPayload(profile, batchFiles, true),
    [profile, batchFiles]
  );

  const txWifiUri = useMemo(
    () => buildWifiUri(profile.ssid, profile.password, profile.security),
    [profile.password, profile.security, profile.ssid]
  );

  // Generate QR code image whenever payload or QR view mode changes
  useEffect(() => {
    if (activeTab !== 'tx') return;
    const rawContent = qrMode === 'json' ? JSON.stringify(txPayload) : txWifiUri;
    let cancelled = false;

    QRCode.toDataURL(rawContent, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: qrMode === 'json' ? 'L' : 'M',
      color: { dark: '#070B14', light: '#FFFFFF' },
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
  }, [activeTab, qrMode, txPayload, txWifiUri]);

  const copyWithFeedback = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  const handleAutoDetectIp = async () => {
    setIsDetectingIp(true);
    setIpDetectNote(null);
    const res = await detectLocalIpAddress();
    setProfile((prev) => {
      const next: HotspotProfile = {
        ...prev,
        ip: res.ip,
        ssid: res.ssid || prev.ssid,
      };
      saveHotspotProfile(next);
      return next;
    });
    setIpDetectNote(
      res.detected
        ? `IP lokal terdeteksi: ${res.ip} (${res.source === 'capacitor' ? 'Native APK' : 'LAN Host'}).`
        : `Browser menyamarkan IP lokal (mDNS). Menggunakan gateway default ${res.ip}.`
    );
    setIsDetectingIp(false);
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized: HotspotProfile = {
      ssid: profile.ssid.trim() || 'AEGIS-HOTSPOT',
      password: profile.password,
      security: profile.password
        ? profile.security === 'nopass'
          ? 'WPA'
          : profile.security
        : 'nopass',
      ip: profile.ip.trim() || '192.168.43.1',
      port:
        Number.isInteger(Number(profile.port)) &&
        Number(profile.port) > 0 &&
        Number(profile.port) <= 65535
          ? Number(profile.port)
          : 8765,
      roomToken: profile.roomToken.trim().toUpperCase() || localPeerId,
    };
    setProfile(normalized);
    saveHotspotProfile(normalized);
    setIsEditingProfile(false);
  };

  const stopScanner = async () => {
    const instance = scannerRef.current;
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        await instance.clear();
      } catch {
        // ignore
      }
      scannerRef.current = null;
    }
    setIsScanning(false);
  };

  const handleHotspotPayloadDetected = (payload: HotspotQRPayload) => {
    setBridgeFeedback(null);
    setManualError(null);
    onDetectedHotspotChange(payload);
    onStartPollingConnect(payload);
  };

  const startScanner = async () => {
    setCameraError(null);
    scanLockRef.current = false;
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
          if (scanLockRef.current) return;
          const parsed = parseHotspotQRString(decodedText);
          if (!parsed) return;

          // Lock & stop camera immediately to prevent double scan
          scanLockRef.current = true;
          stopScanner().finally(() => {
            handleHotspotPayloadDetected(parsed);
          });
        },
        () => {
          // Ignore per-frame decode misses
        }
      );
    } catch (err) {
      setIsScanning(false);
      const msg = err instanceof Error ? err.message : '';
      setCameraError(
        msg.includes('NotAllowed') || msg.includes('Permission')
          ? 'Izin kamera ditolak. Aktifkan izin kamera atau tempel payload JSON/link di bawah.'
          : 'Kamera tidak tersedia di perangkat ini. Gunakan input JSON/link manual di bawah.'
      );
    }
  };

  // Cleanup camera when leaving RX tab or unmounting
  useEffect(() => {
    if (activeTab !== 'rx') {
      stopScanner();
    }
    return () => {
      stopScanner();
    };
  }, [activeTab]);

  const handleManualParse = (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    const parsed = parseHotspotQRString(manualPayloadInput);
    if (!parsed) {
      setManualError(
        'Format tidak dikenali. Tempel JSON "AEGIS-HOTSPOT-P2P-V1" atau link ?hotspot=...'
      );
      return;
    }
    setManualPayloadInput('');
    handleHotspotPayloadDetected(parsed);
  };

  const handleConnectWifiAction = async (payload: HotspotQRPayload) => {
    const outcome = await connectWifiBridge(payload);
    setBridgeFeedback(outcome.message);
    if (!pollingState.active) {
      onStartPollingConnect(payload);
    }
  };

  const totalStagedBytes = useMemo(
    () => batchFiles.reduce((acc, f) => acc + f.size, 0),
    [batchFiles]
  );

  const pollProgressPct =
    pollingState.maxAttempts > 0
      ? Math.min(100, Math.round((pollingState.attempt / pollingState.maxAttempts) * 100))
      : 0;
  const isCapacitorNative =
    runtimeEnv === 'capacitor-android' || runtimeEnv === 'capacitor-ios';

  return (
    <div className="flex flex-col gap-3">
      {/* Sub-Tab Bar (TX / RX) when not externally controlled */}
      {showSubTabBar && !forcedTab && (
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#070B14] border border-slate-800">
          <button
            type="button"
            onClick={() => setInternalTab('tx')}
            className={`min-h-[36px] px-2.5 py-1 rounded text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'tx'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Hotspot TX (Auto-Send)
          </button>
          <button
            type="button"
            onClick={() => setInternalTab('rx')}
            className={`min-h-[36px] px-2.5 py-1 rounded text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'rx'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Scan QR Hotspot (RX)
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TX VIEW: PENGIRIM HOTSPOT + PRE-STAGED FILES + QR JSON AUTO-SEND  */}
      {/* ================================================================= */}
      {activeTab === 'tx' && (
        <div className="flex flex-col gap-2.5">
          {/* Pre-staged Files Quick Strip */}
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#070B14] border border-amber-500/35">
            <input
              ref={filePickerRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  onQueueFiles(Array.from(e.target.files));
                }
                e.target.value = '';
              }}
            />
            <div className="min-w-0">
              <span className="block text-[10px] text-amber-400 font-semibold">
                File Siap Auto-Send (Pre-Staged)
              </span>
              <span className="block text-xs font-mono tabular-nums text-slate-100 truncate">
                {batchFiles.length > 0
                  ? `${batchFiles.length} file · ${formatBytes(totalStagedBytes)}`
                  : 'Belum ada file dipilih'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => filePickerRef.current?.click()}
              className="min-h-[36px] px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Pilih File</span>
            </button>
          </div>

          {/* QR Code Frame & Format Switch */}
          <div className="flex flex-col items-center gap-2">
            <div className="p-2.5 bg-white rounded-lg border-2 border-emerald-500/50 shadow-inner">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={
                    qrMode === 'json'
                      ? `QR Hotspot AEGIS-HOTSPOT-P2P-V1 (${profile.ssid})`
                      : `QR Wi-Fi ${profile.ssid}`
                  }
                  className="w-36 h-36 sm:w-40 sm:h-40 object-contain block"
                />
              ) : (
                <div className="w-36 h-36 flex items-center justify-center bg-slate-100 text-slate-600 text-xs font-mono">
                  Memuat QR...
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded bg-[#070B14] border border-slate-800 text-[11px]">
              <button
                type="button"
                onClick={() => setQrMode('json')}
                className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  qrMode === 'json'
                    ? 'bg-emerald-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                QR Hotspot JSON
              </button>
              <button
                type="button"
                onClick={() => setQrMode('wifi')}
                className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  qrMode === 'wifi'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                QR Wi-Fi (WIFI:)
              </button>
            </div>
          </div>

          {/* Compact Hotspot Profile Summary + Edit Toggle */}
          <div className="p-2.5 rounded-md bg-[#070B14] border border-slate-800 flex flex-col gap-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[10px] text-slate-400 block">
                  Profil Hotspot · {profile.security === 'nopass' ? 'Terbuka' : profile.security}
                </span>
                <span className="font-mono font-bold text-emerald-400 truncate block">
                  {profile.ssid}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {profile.password && (
                  <button
                    type="button"
                    onClick={() => copyWithFeedback('tx-pass', profile.password)}
                    className="min-h-[34px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                    title="Salin Password Hotspot"
                  >
                    {copiedKey === 'tx-pass' ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3 text-amber-400" />
                    )}
                    <span>{copiedKey === 'tx-pass' ? 'Disalin' : 'Pass'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsEditingProfile((prev) => !prev)}
                  className="min-h-[34px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <Settings2 className="w-3 h-3 text-emerald-400" />
                  <span>{isEditingProfile ? 'Tutup' : 'Atur'}</span>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 pt-1.5 border-t border-slate-800/80">
              <span>
                {profile.ip}:{profile.port}
              </span>
              <span className="text-amber-400">{profile.roomToken}</span>
            </div>

            {isEditingProfile && (
              <form
                onSubmit={handleSaveProfile}
                className="flex flex-col gap-2 pt-2 border-t border-slate-800"
              >
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="hs-ssid"
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      SSID Hotspot
                    </label>
                    <input
                      id="hs-ssid"
                      type="text"
                      value={profile.ssid}
                      onChange={(e) => setProfile({ ...profile, ssid: e.target.value })}
                      className="w-full min-h-[36px] px-2.5 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none text-xs text-slate-100"
                      placeholder="Nama Hotspot"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="hs-sec"
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Keamanan
                    </label>
                    <select
                      id="hs-sec"
                      value={profile.security}
                      onChange={(e) =>
                        setProfile({
                          ...profile,
                          security: e.target.value as WifiSecurityType,
                        })
                      }
                      className="w-full min-h-[36px] px-2 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none text-xs text-slate-100"
                    >
                      <option value="WPA">WPA / WPA2</option>
                      <option value="WEP">WEP</option>
                      <option value="nopass">Tanpa Password</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="hs-pass"
                    className="block text-[10px] text-slate-400 mb-0.5"
                  >
                    Password Hotspot (opsional)
                  </label>
                  <input
                    id="hs-pass"
                    type="text"
                    value={profile.password}
                    onChange={(e) => {
                      const val = e.target.value;
                      setProfile({
                        ...profile,
                        password: val,
                        security: val && profile.security === 'nopass' ? 'WPA' : !val ? 'nopass' : profile.security,
                      });
                    }}
                    className="w-full min-h-[36px] px-2.5 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100"
                    placeholder="Kosongkan jika terbuka"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <div className="flex items-center justify-between mb-0.5">
                      <label htmlFor="hs-ip" className="text-[10px] text-slate-400">
                        IP Lokal / Gateway
                      </label>
                      <button
                        type="button"
                        onClick={handleAutoDetectIp}
                        disabled={isDetectingIp}
                        className="text-[10px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                      >
                        <Radar className={`w-3 h-3 ${isDetectingIp ? 'animate-spin' : ''}`} />
                        <span>{isDetectingIp ? 'Mendeteksi...' : 'Deteksi IP'}</span>
                      </button>
                    </div>
                    <input
                      id="hs-ip"
                      type="text"
                      value={profile.ip}
                      onChange={(e) => setProfile({ ...profile, ip: e.target.value })}
                      className="w-full min-h-[36px] px-2.5 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100"
                      placeholder="192.168.43.1"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="hs-port"
                      className="block text-[10px] text-slate-400 mb-0.5"
                    >
                      Port
                    </label>
                    <input
                      id="hs-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={profile.port}
                      onChange={(e) =>
                        setProfile({ ...profile, port: Number(e.target.value) || 8765 })
                      }
                      className="w-full min-h-[36px] px-2 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="hs-token"
                    className="block text-[10px] text-slate-400 mb-0.5"
                  >
                    Token Sesi / Room
                  </label>
                  <input
                    id="hs-token"
                    type="text"
                    value={profile.roomToken}
                    onChange={(e) =>
                      setProfile({ ...profile, roomToken: e.target.value.toUpperCase() })
                    }
                    className="w-full min-h-[36px] px-2.5 py-1 rounded bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100 uppercase"
                  />
                </div>

                {ipDetectNote && (
                  <p className="text-[10px] text-amber-300 leading-snug">{ipDetectNote}</p>
                )}

                <button
                  type="submit"
                  className="w-full min-h-[38px] rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
                >
                  Simpan Profil &amp; Perbarui QR
                </button>
              </form>
            )}
          </div>

          {/* Quick Share / Copy Buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => copyWithFeedback('json', JSON.stringify(txPayload))}
              className="min-h-[38px] px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === 'json' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>JSON Disalin</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Salin JSON</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => copyWithFeedback('uri', buildHotspotShareUrl(txPayload))}
              className="min-h-[38px] px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copiedKey === 'uri' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Link Disalin</span>
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5 text-amber-400" />
                  <span>Salin Link</span>
                </>
              )}
            </button>
          </div>

          {/* Runtime / Capacitor Native Host Bridge */}
          <div className="px-2.5 py-2 rounded-md bg-[#070B14]/80 border border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
            <div className="min-w-0">
              <span className="text-slate-400 block truncate">
                {getRuntimeLabel(runtimeEnv)}
              </span>
              {nativeHostStatus.message && (
                <span className="text-[10px] text-amber-300 block leading-tight mt-0.5">
                  {nativeHostStatus.message}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onToggleNativeHost(profile)}
              className={`min-h-[32px] px-2.5 py-1 rounded border text-[11px] font-medium flex items-center gap-1 shrink-0 whitespace-nowrap cursor-pointer ${
                nativeHostStatus.active
                  ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300'
                  : isCapacitorNative
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700'
              }`}
              title="Aktifkan/Cek Bridge Server Lokal APK Capacitor"
            >
              <Server className="w-3 h-3" />
              <span>{nativeHostStatus.active ? 'Host Aktif' : 'Bridge APK'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* RX VIEW: PENERIMA SCAN QR HOTSPOT -> KONEK -> AUTO-RETRY POLLING  */}
      {/* ================================================================= */}
      {activeTab === 'rx' && (
        <div className="flex flex-col gap-3">
          {/* Camera Scanner Viewport */}
          <div className="relative rounded-md overflow-hidden bg-[#070B14] border border-slate-800">
            <div
              id={readerElementId}
              className={`w-full ${isScanning ? 'min-h-[195px]' : 'h-0 overflow-hidden'}`}
            />

            {!isScanning && (
              <div className="p-4 flex flex-col items-center justify-center text-center gap-2 min-h-[136px]">
                <div className="w-10 h-10 rounded-lg bg-emerald-500/10 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-100">
                    Pindai QR Hotspot Pengirim
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Kamera berhenti otomatis setelah QR terbaca (anti scan ganda)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={startScanner}
                  className="min-h-[40px] px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Aktifkan Kamera</span>
                </button>
              </div>
            )}

            {isScanning && (
              <div className="p-2 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between gap-2">
                <span className="text-[11px] text-emerald-400 font-medium truncate">
                  Arahkan ke QR AEGIS-HOTSPOT-P2P-V1
                </span>
                <button
                  type="button"
                  onClick={stopScanner}
                  className="min-h-[34px] px-3 py-1 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-xs font-medium flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <CameraOff className="w-3.5 h-3.5" />
                  <span>Tutup</span>
                </button>
              </div>
            )}
          </div>

          {cameraError && (
            <div className="flex items-start gap-2 p-2.5 rounded-md bg-red-500/10 border border-red-500/35 text-xs text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
              <span>{cameraError}</span>
            </div>
          )}

          {/* Kartu Status: Jalur Hotspot Terdeteksi */}
          {detectedHotspot && (
            <div className="p-3 rounded-md bg-[#070B14] border border-emerald-500/50 flex flex-col gap-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <span className="font-display text-sm font-bold tracking-wide text-emerald-400 uppercase flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  Jalur Hotspot Terdeteksi
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onCancelPolling();
                    onDetectedHotspotChange(null);
                    setBridgeFeedback(null);
                  }}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                  aria-label="Hapus jalur hotspot terdeteksi"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="p-2 rounded bg-slate-900/90 border border-slate-800 min-w-0">
                  <span className="text-[10px] text-slate-400 block font-sans">
                    SSID ({detectedHotspot.security === 'nopass' ? 'Terbuka' : detectedHotspot.security})
                  </span>
                  <span className="text-amber-300 font-bold block truncate">
                    {detectedHotspot.ssid}
                  </span>
                </div>
                <div className="p-2 rounded bg-slate-900/90 border border-slate-800 min-w-0 flex items-center justify-between gap-1">
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-400 block font-sans">Password</span>
                    <span className="text-slate-100 block truncate">
                      {detectedHotspot.password || '(Kosong)'}
                    </span>
                  </div>
                  {detectedHotspot.password && (
                    <button
                      type="button"
                      onClick={() => copyWithFeedback('rx-pass', detectedHotspot.password)}
                      className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 shrink-0 cursor-pointer"
                      title="Salin Password"
                      aria-label="Salin Password Hotspot"
                    >
                      {copiedKey === 'rx-pass' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between px-2 py-1.5 rounded bg-slate-900/70 border border-slate-800 font-mono text-[11px] tabular-nums text-slate-300">
                <span>
                  IP: {detectedHotspot.localEndpoint.ip}:{detectedHotspot.localEndpoint.port}
                </span>
                <span className="text-emerald-400">
                  {detectedHotspot.localEndpoint.roomToken}
                </span>
              </div>

              {/* Ringkasan File Siap Auto-Send */}
              {detectedHotspot.stagedSummary.count > 0 && (
                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] space-y-1">
                  <div className="flex items-center justify-between text-amber-300 font-semibold">
                    <span>
                      Auto-Send: {detectedHotspot.stagedSummary.count} file
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatBytes(detectedHotspot.stagedSummary.totalSize)}
                    </span>
                  </div>
                  {detectedHotspot.stagedSummary.files.length > 0 && (
                    <p className="text-slate-300 truncate">
                      {detectedHotspot.stagedSummary.files.map((f) => f.name).join(', ')}
                    </p>
                  )}
                </div>
              )}

              {/* Wi-Fi Connection Bridge Actions */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleConnectWifiAction(detectedHotspot)}
                  className="min-h-[40px] px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Wifi className="w-3.5 h-3.5 shrink-0" />
                  <span>{isCapacitorNative ? 'Konek Wi-Fi' : 'Buka Wi-Fi'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    copyWithFeedback(
                      'rx-wifi-uri',
                      buildWifiUri(
                        detectedHotspot.ssid,
                        detectedHotspot.password,
                        detectedHotspot.security
                      )
                    )
                  }
                  className="min-h-[40px] px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {copiedKey === 'rx-wifi-uri' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-300">URI Disalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Salin WIFI:</span>
                    </>
                  )}
                </button>
              </div>

              {bridgeFeedback && (
                <p className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded px-2.5 py-1.5 leading-snug">
                  {bridgeFeedback}
                </p>
              )}

              {/* Auto-Retry Polling Panel (500ms / up to 18s for DHCP) */}
              <div className="p-2.5 rounded bg-slate-900/90 border border-slate-800 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                  <span
                    className={`font-semibold flex items-center gap-1.5 ${
                      pollingState.phase === 'connected'
                        ? 'text-emerald-400'
                        : pollingState.phase === 'timeout'
                        ? 'text-red-400'
                        : pollingState.active
                        ? 'text-amber-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {pollingState.active && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    )}
                    {pollingState.phase === 'connected'
                      ? 'Terhubung · Auto-Send Aktif'
                      : pollingState.phase === 'timeout'
                      ? 'Timeout · Ulangi Polling'
                      : pollingState.active
                      ? `Auto-Retry ${pollingState.attempt}/${pollingState.maxAttempts}`
                      : 'Siap Polling (500 ms)'}
                  </span>
                  <span className="text-slate-400">{pollingState.intervalMs} ms</span>
                </div>

                {pollingState.active && (
                  <div className="w-full h-1.5 rounded-sm bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-150"
                      style={{ width: `${pollProgressPct}%` }}
                    />
                  </div>
                )}

                {pollingState.message && (
                  <p className="text-[11px] text-slate-300 leading-snug">
                    {pollingState.message}
                  </p>
                )}

                {pollingState.active ? (
                  <button
                    type="button"
                    onClick={onCancelPolling}
                    className="w-full min-h-[36px] px-3 py-1.5 rounded bg-red-500/15 border border-red-500/40 hover:bg-red-500/25 text-red-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>Hentikan Polling</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onStartPollingConnect(detectedHotspot)}
                    className="w-full min-h-[36px] px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {pollingState.phase === 'timeout'
                        ? 'Coba Auto-Retry Lagi (18d)'
                        : 'Mulai Auto-Retry Polling'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Manual Payload / Link Paste Fallback */}
          <form onSubmit={handleManualParse} className="flex flex-col gap-1.5">
            <label
              htmlFor="manual-hotspot-json"
              className="text-[11px] font-medium text-slate-400"
            >
              Atau Tempel Payload JSON / Link Hotspot
            </label>
            <div className="flex items-center gap-2">
              <input
                id="manual-hotspot-json"
                type="text"
                value={manualPayloadInput}
                onChange={(e) => setManualPayloadInput(e.target.value)}
                placeholder='{"protocol":"AEGIS-HOTSPOT-P2P-V1",...}'
                className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-md bg-[#070B14] border border-slate-700 focus:border-emerald-500 focus:outline-none font-mono text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={!manualPayloadInput.trim()}
                className="min-h-[40px] px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Baca
              </button>
            </div>
            {manualError && <p className="text-[11px] text-red-400">{manualError}</p>}
          </form>
        </div>
      )}
    </div>
  );
};
