import React, { useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileUp,
  FolderOpen,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  BatchFileItem,
  ConnectedPeerInfo,
  FileTransferItem,
  OperationalMode,
  SharedMessageItem,
} from '../types/p2p';
import {
  formatBytes,
  formatEta,
  formatSpeed,
  getFileCategoryTag,
} from '../utils/formatters';

interface TransferWorkspaceProps {
  operationalMode: OperationalMode;
  connectedPeers: ConnectedPeerInfo[];
  batchFiles: BatchFileItem[];
  transfers: FileTransferItem[];
  messages: SharedMessageItem[];
  onQueueFiles: (files: File[]) => void;
  onRemoveBatchFile: (batchFileId: string) => void;
  onClearBatch: () => void;
  onResendBatchToAll: () => void;
  onCancelTransfer: (id: string) => void;
  onClearCompleted: () => void;
  onSendMessage: (payload: { title?: string; text: string; url?: string }) => boolean;
}

export const TransferWorkspace: React.FC<TransferWorkspaceProps> = ({
  operationalMode,
  connectedPeers,
  batchFiles,
  transfers,
  messages,
  onQueueFiles,
  onRemoveBatchFile,
  onClearBatch,
  onResendBatchToAll,
  onCancelTransfer,
  onClearCompleted,
  onSendMessage,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showTextComposer, setShowTextComposer] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const activePeers = connectedPeers.filter((p) => p.status === 'connected');
  const isConnected = activePeers.length > 0;

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onQueueFiles(Array.from(fileList));
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    handleFilesSelected(e.dataTransfer.files);
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed) return;
    const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
    const ok = onSendMessage({
      text: trimmed,
      url: isUrl ? trimmed : undefined,
    });
    if (ok) {
      setTextInput('');
      setShowTextComposer(false);
    }
  };

  const handleShareFileToApp = async (item: FileTransferItem) => {
    if (!item.file && !item.blobUrl) return;

    try {
      if (
        item.file &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function'
      ) {
        const shareData: ShareData = {
          title: item.name,
          files: [item.file],
        };
        if (!navigator.canShare || navigator.canShare(shareData)) {
          await navigator.share(shareData);
          return;
        }
      }

      if (item.blobUrl) {
        const a = document.createElement('a');
        a.href = item.blobUrl;
        a.download = item.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setShareFeedback(
          `File "${item.name}" diunduh. Buka dari folder Unduhan untuk meneruskan ke aplikasi lain.`
        );
        setTimeout(() => setShareFeedback(null), 3500);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setShareFeedback('Browser tidak mendukung berbagi file langsung. Gunakan tombol Simpan.');
      setTimeout(() => setShareFeedback(null), 3200);
    }
  };

  const handleCopyMessage = async (msg: SharedMessageItem) => {
    try {
      await navigator.clipboard.writeText(msg.url || msg.text);
      setCopiedMsgId(msg.id);
      setTimeout(() => setCopiedMsgId(null), 1800);
    } catch {
      // ignore
    }
  };

  const hasClearable = transfers.some(
    (t) => t.status === 'completed' || t.status === 'cancelled' || t.status === 'error'
  );

  const activeTransfers = transfers.filter(
    (t) => t.status === 'transferring' || t.status === 'queued'
  );
  const completedTransfers = transfers.filter(
    (t) => t.status !== 'transferring' && t.status !== 'queued'
  );

  const isOfflineMode = operationalMode === 'offline';

  return (
    <div className="flex flex-col h-full min-h-0 gap-3">
      {/* File Dropzone & Quick Controls */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`relative rounded-lg border-2 border-dashed transition-colors p-3 sm:p-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0 ${
          isDragging
            ? isOfflineMode
              ? 'border-emerald-400 bg-emerald-500/10'
              : 'border-amber-400 bg-amber-500/10'
            : 'border-slate-700/80 bg-[#070B14]/70 hover:border-amber-500/50'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto">
          <div
            className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
              isOfflineMode
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-400'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
            }`}
          >
            <FileUp className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-100 truncate">
              {isConnected
                ? activePeers.length === 1
                  ? `Siap Kirim ke ${activePeers[0].peerId}`
                  : `Siap Kirim ke ${activePeers.length} Perangkat`
                : isOfflineMode
                ? 'Pre-Stage File untuk Auto-Send Hotspot'
                : 'Pilih Paket File untuk Banyak HP'}
            </p>
            <p className="text-xs text-slate-400 truncate">
              {isOfflineMode
                ? 'File otomatis terkirim begitu penerima terhubung ke hotspot lokal Anda'
                : 'Setiap HP yang memindai QR bergantian akan otomatis menerima paket file'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`flex-1 sm:flex-none min-h-[42px] px-4 py-2 rounded-md text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              isOfflineMode
                ? 'bg-emerald-500 hover:bg-emerald-400'
                : 'bg-amber-500 hover:bg-amber-400'
            }`}
          >
            <FolderOpen className="w-4 h-4" />
            <span>Pilih File</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTextComposer((prev) => !prev)}
            className={`min-h-[42px] px-3 py-2 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              showTextComposer
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-slate-200'
            }`}
            title="Kirim Teks atau Tautan"
          >
            <MessageSquarePlus className="w-4 h-4" />
            <span>Teks/Link</span>
          </button>
        </div>
      </div>

      {/* Persistent Staged / Broadcast File Batch Strip */}
      {batchFiles.length > 0 && (
        <div
          className={`rounded-md bg-[#070B14]/90 border p-2.5 flex flex-col gap-2 shrink-0 ${
            isOfflineMode ? 'border-emerald-500/40' : 'border-amber-500/35'
          }`}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs min-w-0">
              <Users
                className={`w-3.5 h-3.5 shrink-0 ${
                  isOfflineMode ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span
                className={`font-semibold truncate ${
                  isOfflineMode ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {isOfflineMode
                  ? `Staged Auto-Send (${batchFiles.length} file)`
                  : `Paket Siar Multi-HP (${batchFiles.length} file)`}
              </span>
              <span className="hidden sm:inline text-[11px] text-slate-400 font-mono tabular-nums">
                · {formatBytes(batchFiles.reduce((acc, f) => acc + f.size, 0))}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {isConnected && (
                <button
                  type="button"
                  onClick={onResendBatchToAll}
                  className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  title="Kirim ulang seluruh paket ke semua HP yang sedang terhubung"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Kirim Ulang</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClearBatch}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-red-500/20 text-slate-300 hover:text-red-300 text-[11px] font-medium cursor-pointer"
              >
                Kosongkan
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto tactical-scroll pb-0.5">
            {batchFiles.map((bf) => (
              <div
                key={bf.id}
                className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-900 border border-slate-700/80 text-[11px] shrink-0 max-w-[220px]"
              >
                <span className="truncate text-slate-100 font-medium">{bf.name}</span>
                <span className="text-slate-400 font-mono tabular-nums shrink-0">
                  ({formatBytes(bf.size)})
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveBatchFile(bf.id)}
                  className="p-0.5 rounded hover:bg-red-500/20 text-slate-400 hover:text-red-300 cursor-pointer shrink-0"
                  title={`Hapus ${bf.name}`}
                  aria-label={`Hapus ${bf.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Quick Text / Link Composer */}
      {showTextComposer && (
        <form
          onSubmit={handleSendText}
          className="flex items-center gap-2 p-2.5 rounded-md bg-[#070B14] border border-slate-800 shrink-0"
        >
          <input
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={
              isConnected
                ? 'Ketik pesan singkat atau tempel tautan URL untuk semua HP terhubung...'
                : 'Hubungkan minimal 1 perangkat untuk mengirim pesan'
            }
            disabled={!isConnected}
            className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded bg-slate-900 border border-slate-700 focus:border-amber-500 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!isConnected || !textInput.trim()}
            className="min-h-[40px] px-3.5 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Kirim</span>
          </button>
        </form>
      )}

      {shareFeedback && (
        <div className="px-3 py-2 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 shrink-0">
          {shareFeedback}
        </div>
      )}

      {/* Scrollable Transfer & Interop Feed */}
      <div className="flex-1 min-h-0 overflow-y-auto tactical-scroll pr-1 flex flex-col gap-3">
        {/* Active & Queued Transfers */}
        {activeTransfers.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-slate-400 px-0.5">
              <span className="font-semibold text-amber-400">
                Transfer Berjalan ({activeTransfers.length})
              </span>
              <span className="font-mono text-[11px]">
                Chunk 128 KB · Backpressure Aktif
              </span>
            </div>

            {activeTransfers.map((item) => {
              const cat = getFileCategoryTag(item.name, item.mimeType);
              const remaining = Math.max(0, item.size - item.transferredBytes);
              return (
                <div
                  key={item.id}
                  className="p-3 rounded-md bg-[#070B14]/90 border border-slate-800 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] font-bold text-amber-400 shrink-0">
                        {cat.label}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-medium text-slate-100 truncate">
                          {item.name}
                        </p>
                        <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                          <span
                            className={
                              item.direction === 'outgoing'
                                ? 'text-amber-300'
                                : 'text-emerald-300'
                            }
                          >
                            {item.direction === 'outgoing' ? 'KIRIM' : 'TERIMA'}
                            {item.peerId ? ` · ${item.peerId}` : ''}
                            {item.transport && item.transport !== 'webrtc' ? ' (LAN)' : ''}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {formatBytes(item.transferredBytes)} / {formatBytes(item.size)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-sm font-bold text-amber-400 tabular-nums">
                        {item.progress}%
                      </span>
                      <button
                        type="button"
                        onClick={() => onCancelTransfer(item.id)}
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 flex items-center justify-center cursor-pointer"
                        title="Batalkan Transfer"
                        aria-label="Batalkan Transfer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Tactical Progress Bar */}
                  <div className="w-full h-2.5 rounded-sm bg-slate-900 border border-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 via-amber-400 to-emerald-400 transition-all duration-100"
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span className="text-emerald-400">
                      {item.status === 'queued'
                        ? isConnected
                          ? 'Menunggu giliran antrean...'
                          : 'Siap dikirim saat terhubung'
                        : `Kecepatan: ${formatSpeed(item.speedBps)}`}
                    </span>
                    <span>Sisa waktu: {formatEta(remaining, item.speedBps)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Shared Text / URL Interop Messages */}
        {messages.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-slate-300 px-0.5">
              Pesan &amp; Tautan Lintas Aplikasi ({messages.length})
            </span>
            {messages.map((msg) => (
              <div
                key={msg.id}
                className="p-2.5 rounded-md bg-[#070B14]/80 border border-slate-800 flex items-start justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    {msg.direction === 'outgoing' ? (
                      <ArrowUpRight className="w-3.5 h-3.5 text-amber-400" />
                    ) : (
                      <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    <span>
                      {msg.direction === 'outgoing' ? 'Terkirim' : 'Diterima'}
                      {msg.peerId ? ` · ${msg.peerId}` : ''}
                    </span>
                    {msg.title && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate text-slate-300 font-medium">
                          {msg.title}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="text-xs text-slate-100 mt-1 break-all">{msg.text}</p>
                  {msg.url && msg.url !== msg.text && (
                    <p className="text-[11px] text-sky-400 mt-0.5 break-all">{msg.url}</p>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyMessage(msg)}
                    className="min-h-[36px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1 cursor-pointer"
                    aria-label="Salin pesan"
                  >
                    {copiedMsgId === msg.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {msg.url && /^https?:\/\//i.test(msg.url) && (
                    <a
                      href={msg.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[36px] px-2.5 py-1 rounded bg-sky-500/15 border border-sky-500/35 hover:bg-sky-500/25 text-sky-300 text-xs flex items-center gap-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka</span>
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Completed / History File List */}
        {completedTransfers.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-xs font-semibold text-slate-300">
                Riwayat Transfer ({completedTransfers.length})
              </span>
              {hasClearable && (
                <button
                  type="button"
                  onClick={onClearCompleted}
                  className="text-[11px] text-slate-400 hover:text-red-300 flex items-center gap-1 py-1 px-2 rounded hover:bg-slate-800/70 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Bersihkan</span>
                </button>
              )}
            </div>

            {completedTransfers.map((item) => {
              const cat = getFileCategoryTag(item.name, item.mimeType);
              const isErrorOrCancel = item.status === 'error' || item.status === 'cancelled';

              return (
                <div
                  key={item.id}
                  className="p-2.5 sm:p-3 rounded-md bg-[#070B14]/75 border border-slate-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded flex items-center justify-center font-mono text-[10px] font-bold border shrink-0 ${
                        isErrorOrCancel
                          ? 'bg-red-500/10 border-red-500/35 text-red-400'
                          : item.direction === 'incoming'
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-400'
                          : 'bg-amber-500/10 border-amber-500/35 text-amber-400'
                      }`}
                    >
                      {cat.label}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-medium text-slate-100 truncate">
                        {item.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          {item.direction === 'incoming' ? (
                            <ArrowDownLeft className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <ArrowUpRight className="w-3 h-3 text-amber-400" />
                          )}
                          {item.direction === 'incoming' ? 'Diterima' : 'Terkirim'}
                          {item.peerId ? ` · ${item.peerId}` : ''}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(item.size)}</span>
                        {!isErrorOrCancel && item.speedBps > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-400">
                              {formatSpeed(item.speedBps)}
                            </span>
                          </>
                        )}
                        {item.status === 'cancelled' && (
                          <span className="text-red-400">· Dibatalkan</span>
                        )}
                        {item.status === 'error' && (
                          <span className="text-red-400">
                            · {item.errorMessage || 'Gagal'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {item.direction === 'incoming' &&
                    item.status === 'completed' &&
                    item.blobUrl && (
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={item.blobUrl}
                          download={item.name}
                          className="flex-1 sm:flex-none min-h-[38px] px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Simpan</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => handleShareFileToApp(item)}
                          className="flex-1 sm:flex-none min-h-[38px] px-3 py-1.5 rounded bg-amber-500/15 border border-amber-500/40 hover:bg-amber-500/25 text-amber-300 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Bagikan / Buka</span>
                        </button>
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        )}

        {/* Empty State */}
        {transfers.length === 0 && batchFiles.length === 0 && messages.length === 0 && (
          <div className="flex-1 min-h-[150px] rounded-md border border-slate-800/80 bg-[#070B14]/45 flex flex-col items-center justify-center text-center p-6 gap-2">
            <div className="w-11 h-11 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-amber-400/80">
              <Share2 className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-slate-200">
              {isOfflineMode
                ? 'Mode Tanpa Internet (Offline LAN / Hotspot)'
                : 'Mode Dengan Internet (WebRTC P2P · Prioritas LAN)'}
            </p>
            <p className="text-xs text-slate-400 max-w-md">
              {isOfflineMode
                ? 'Alur cepat: Nyalakan Hotspot → Pilih file di atas (pre-staged) → Tampilkan QR Hotspot → Penerima scan & konek hotspot → File terkirim otomatis (chunk 128 KB).'
                : 'Pilih file sekali, lalu biarkan banyak HP memindai QR Code Anda secara bergantian — atau gunakan Mode Scan Beruntun. Otomatis memakai jalur LAN lokal bila satu Wi-Fi.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
