import { useEffect, useRef, useState } from 'react';
import type { OverlayAsset } from '../../contracts/manifest.ts';
import { formatBytes, shortSha } from '../../contracts/manifest.ts';
import { withCacheBust } from '../../services/github/urlBuilder.ts';
import { downloadSingleAsset } from '../../services/download/assetDownloader.ts';
import { requiresOptInFullRes, lightboxFrameAspectClass } from './lightboxPolicy.ts';

// Evaluated once. Vite sets BASE_URL to './' in production and '/' in dev.
const BASE = import.meta.env.BASE_URL || '/';
function withBase(relativePath: string): string {
  const base = BASE.endsWith('/') ? BASE : `${BASE}/`;
  return `${base}${relativePath.replace(/^\/+/, '')}`;
}

export interface LightboxModalProps {
  assets: OverlayAsset[];
  index: number;
  onClose: () => void;
  onNavigate: (nextIndex: number) => void;
}

type BackgroundMode = 'dark' | 'light' | 'checker';

interface CopyFeedback {
  kind: 'idle' | 'ok' | 'fail';
  id: number;
}

type DownloadState = 'idle' | 'running' | 'done' | 'error' | 'aborted';

interface DownloadFeedback {
  state: DownloadState;
  message: string | null;
}

interface ViewState {
  id: string;
  fullLoaded: boolean;
  thumbLoaded: boolean;
  failed: boolean;
  retry: number;
  dimensions: { w: number; h: number } | null;
  /** Set only after the user explicitly asks for a big file's full resolution. */
  fullRequested: boolean;
}

function freshView(id: string): ViewState {
  return {
    id,
    fullLoaded: false,
    thumbLoaded: false,
    failed: false,
    retry: 0,
    dimensions: null,
    fullRequested: false,
  };
}

const BG_OPTIONS: ReadonlyArray<{ value: BackgroundMode; label: string }> = [
  { value: 'dark', label: 'Gelap' },
  { value: 'light', label: 'Terang' },
  { value: 'checker', label: 'Checkerboard' },
];

const FOCUSABLE = 'button:not([disabled]), a[href], input, [tabindex]:not([tabindex="-1"])';

export function LightboxModal({ assets, index, onClose, onNavigate }: LightboxModalProps) {
  const asset = assets[index] ?? assets[0];
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  const [background, setBackground] = useState<BackgroundMode>('dark');
  const [view, setView] = useState<ViewState>(() => freshView(asset.id));
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>({ kind: 'idle', id: 0 });
  const [download, setDownload] = useState<DownloadFeedback>({ state: 'idle', message: null });

  // One in-flight download at a time. The token invalidates late resolutions so
  // a promise from a previous asset (or a closed modal) can never write state.
  const downloadAbortRef = useRef<AbortController | null>(null);
  const downloadTokenRef = useRef(0);
  const downloadTimerRef = useRef<number | null>(null);

  const count = assets.length;
  const goPrev = () => onNavigate((index - 1 + count) % count);
  const goNext = () => onNavigate((index + 1) % count);

  // The id guard makes stale per-asset flags read as defaults on the very first
  // render after navigation, so a previous image never flashes before the reset.
  const fresh = view.id === asset.id;
  const fullLoaded = fresh && view.fullLoaded;
  const thumbLoaded = fresh && view.thumbLoaded;
  const failed = fresh && view.failed;
  const retry = fresh ? view.retry : 0;
  const dimensions = fresh ? view.dimensions : null;
  const fullRequested = fresh && view.fullRequested;

  // Big files with a thumbnail stay thumbnail-only until the user opts in.
  // Everything else keeps the automatic progressive two-layer preview.
  const optIn = requiresOptInFullRes(asset);
  const showFullLayer = !optIn || fullRequested;
  const frameAspectClass = lightboxFrameAspectClass(asset.folder);

  const thumbSrc = asset.thumbUrl ? withBase(asset.thumbUrl) : null;
  // withCacheBust only reads the first 8 chars, so the retry marker goes in front.
  const fullSrc = withCacheBust(asset.rawUrl, retry === 0 ? asset.sha : `r${retry}-${asset.sha}`);
  const showFallback = failed && !thumbLoaded;

  // Mount = open. Remember the trigger, lock scroll, move focus into the dialog.
  // Closing (unmount) also cancels any download still in flight.
  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus();
      downloadTokenRef.current += 1;
      downloadAbortRef.current?.abort();
      downloadAbortRef.current = null;
      if (downloadTimerRef.current !== null) {
        window.clearTimeout(downloadTimerRef.current);
        downloadTimerRef.current = null;
      }
    };
  }, []);

  // Keyboard: Esc closes, arrows wrap, Tab stays inside the dialog.
  // No dependency array keeps the closures fresh on every navigation.
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
      } else if (event.key === 'Tab') {
        const nodes = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
        if (!nodes || nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  });

  // Reset every per-asset flag when the displayed asset changes. Arrow navigation
  // lands here too, so it aborts the previous asset's download automatically.
  useEffect(() => {
    downloadTokenRef.current += 1;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    if (downloadTimerRef.current !== null) {
      window.clearTimeout(downloadTimerRef.current);
      downloadTimerRef.current = null;
    }
    setView(freshView(asset.id));
    setCopyFeedback({ kind: 'idle', id: 0 });
    setDownload({ state: 'idle', message: null });
  }, [asset.id]);

  // Revert the copy label after ~1.8s. The id makes repeated copies restart the timer.
  useEffect(() => {
    if (copyFeedback.kind === 'idle') return;
    const timer = window.setTimeout(() => setCopyFeedback({ kind: 'idle', id: 0 }), 1800);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(asset.rawUrl);
      setCopyFeedback({ kind: 'ok', id: Date.now() });
    } catch {
      setCopyFeedback({ kind: 'fail', id: Date.now() });
    }
  };

  const handleDownload = async () => {
    if (download.state === 'running') return;

    const token = downloadTokenRef.current + 1;
    downloadTokenRef.current = token;
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    if (downloadTimerRef.current !== null) {
      window.clearTimeout(downloadTimerRef.current);
      downloadTimerRef.current = null;
    }
    setDownload({ state: 'running', message: null });

    const result = await downloadSingleAsset(asset, { signal: controller.signal });

    // Asset changed, modal closed, or a newer download started: drop this result.
    if (downloadTokenRef.current !== token) return;
    downloadAbortRef.current = null;

    if (result.ok) {
      setDownload({ state: 'done', message: null });
      downloadTimerRef.current = window.setTimeout(() => {
        if (downloadTokenRef.current === token) setDownload({ state: 'idle', message: null });
        downloadTimerRef.current = null;
      }, 1800);
    } else if (result.reason === 'aborted') {
      // Cancelling is a normal outcome — no error message, just idle again.
      setDownload({ state: 'idle', message: null });
    } else {
      setDownload({ state: 'error', message: result.message });
    }
  };

  const handleCancelDownload = () => {
    // Invalidate this token immediately so the aborted promise's resolution is
    // ignored; the UI returns to idle without waiting for the fetch to settle.
    downloadTokenRef.current += 1;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    setDownload({ state: 'idle', message: null });
  };

  const handleRetry = () => {
    setView((prev) => ({
      ...prev,
      id: asset.id,
      failed: false,
      fullLoaded: false,
      dimensions: null,
      fullRequested: true,
      retry: (prev.id === asset.id ? prev.retry : 0) + 1,
    }));
  };

  // Explicit opt-in: start loading the full-resolution layer for this asset only.
  const handleRequestFull = () => {
    setView((prev) => ({
      ...prev,
      id: asset.id,
      fullRequested: true,
      failed: false,
      fullLoaded: false,
      dimensions: null,
      retry: 0,
    }));
  };

  const downloadLabel =
    download.state === 'running'
      ? 'Mengunduh…'
      : download.state === 'done'
        ? 'Tersimpan!'
        : `Unduh (${formatBytes(asset.sizeBytes)})`;

  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Pratinjau frame"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="lightbox__panel" ref={panelRef} tabIndex={-1}>
        <header className="lightbox__topbar">
          <span className="lightbox__position">{index + 1} / {count}</span>
          <div className="lightbox__bg" role="group" aria-label="Latar belakang pratinjau">
            {BG_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`lightbox__bg-btn${background === option.value ? ' lightbox__bg-btn--active' : ''}`}
                aria-pressed={background === option.value}
                onClick={() => setBackground(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button type="button" className="lightbox__close" onClick={onClose} aria-label="Tutup pratinjau">×</button>
        </header>

        <div className="lightbox__body">
          <div className={`lightbox__stage lightbox__stage--${background}`}>
            <button type="button" className="lightbox__nav lightbox__nav--prev" onClick={goPrev} aria-label="Frame sebelumnya">‹</button>

            {showFallback ? (
              <div className="asset-fallback asset-fallback--lightbox">
                <p className="asset-fallback__title">{asset.name}</p>
                <p className="asset-fallback__msg">Gambar gagal dimuat.</p>
                {asset.isSuspectLfs && (
                  <p className="asset-fallback__lfs">
                    File ini terdeteksi sebagai pointer Git LFS. Buka raw untuk melihat isinya.
                  </p>
                )}
                <div className="asset-fallback__actions">
                  <button type="button" className="btn btn--ghost" onClick={handleRetry}>Coba Lagi</button>
                  <a className="btn btn--ghost" href={asset.rawUrl} target="_blank" rel="noopener noreferrer">Buka Raw</a>
                </div>
              </div>
            ) : (
              <div className={`lightbox__frame ${frameAspectClass}`} key={asset.id}>
                {!fullLoaded && !thumbLoaded && (
                  <span className="lightbox__shimmer" aria-hidden="true" />
                )}

                {thumbSrc && (
                  <img
                    className="lightbox__layer lightbox__layer--thumb"
                    src={thumbSrc}
                    alt=""
                    aria-hidden="true"
                    onLoad={() => setView((prev) => ({ ...prev, id: asset.id, thumbLoaded: true }))}
                    onError={() => setView((prev) => ({ ...prev, id: asset.id, thumbLoaded: false }))}
                  />
                )}

                {showFullLayer && (
                  <img
                    className={`lightbox__layer lightbox__layer--full${fullLoaded ? ' lightbox__layer--full-loaded' : ''}`}
                    src={fullSrc}
                    alt={asset.name}
                    onLoad={(event) => {
                      const w = event.currentTarget.naturalWidth;
                      const h = event.currentTarget.naturalHeight;
                      setView((prev) => ({ ...prev, id: asset.id, fullLoaded: true, dimensions: { w, h } }));
                    }}
                    onError={() => setView((prev) => ({ ...prev, id: asset.id, failed: true }))}
                  />
                )}

                {thumbSrc && !fullLoaded && !failed && (
                  <span className="lightbox__quality">Pratinjau</span>
                )}

                {optIn && !fullRequested && !failed && (
                  <div className="lightbox__optin">
                    <button
                      type="button"
                      className="btn btn--primary lightbox__optin-btn"
                      onClick={handleRequestFull}
                    >
                      Muat Resolusi Penuh ({formatBytes(asset.sizeBytes)})
                    </button>
                    <p className="lightbox__optin-hint">
                      Hemat kuota — pratinjau ditampilkan sampai resolusi penuh diminta.
                    </p>
                  </div>
                )}
              </div>
            )}

            {failed && thumbLoaded && (
              <div className="lightbox__notice" role="status">
                <span>Gambar penuh gagal dimuat. Pratinjau tetap ditampilkan.</span>
                <a className="btn btn--ghost" href={asset.rawUrl} target="_blank" rel="noopener noreferrer">Buka Raw</a>
              </div>
            )}

            <button type="button" className="lightbox__nav lightbox__nav--next" onClick={goNext} aria-label="Frame berikutnya">›</button>
          </div>

          <aside className="lightbox__meta">
            <h2 className="lightbox__meta-title">{asset.name}</h2>
            <span className="lightbox__meta-folder">{asset.folder}</span>
            <code className="lightbox__path">{asset.path}</code>

            <dl className="lightbox__facts">
              <div className="lightbox__fact">
                <dt>Ukuran</dt>
                <dd>{formatBytes(asset.sizeBytes)}</dd>
              </div>
              <div className="lightbox__fact">
                <dt>Dimensi</dt>
                <dd>{dimensions ? `${dimensions.w} × ${dimensions.h}` : '—'}</dd>
              </div>
              <div className="lightbox__fact">
                <dt>SHA</dt>
                <dd><code>{shortSha(asset.sha)}</code></dd>
              </div>
            </dl>

            <div className="lightbox__actions">
              <div className="lightbox__download-row">
                <button
                  type="button"
                  className="btn btn--primary lightbox__download-btn"
                  onClick={handleDownload}
                  disabled={download.state === 'running'}
                >
                  {downloadLabel}
                </button>
                {download.state === 'running' && (
                  <button
                    type="button"
                    className="btn btn--ghost lightbox__cancel-btn"
                    onClick={handleCancelDownload}
                  >
                    Batal
                  </button>
                )}
              </div>
              <button type="button" className="btn btn--ghost" onClick={handleCopy}>
                {copyFeedback.kind === 'ok' ? 'Tersalin!' : 'Salin Raw URL'}
              </button>
              <a className="btn btn--ghost" href={asset.rawUrl} target="_blank" rel="noopener noreferrer">Buka Asli</a>
              {download.state === 'error' && download.message !== null && (
                <p className="lightbox__download-note" role="alert">
                  Unduhan gagal: {download.message}. Coba lagi atau gunakan "Buka Asli".
                </p>
              )}
              {copyFeedback.kind === 'fail' && (
                <p className="lightbox__copy-note" role="status">
                  Gagal menyalin. Gunakan tautan Buka Asli untuk menyalin manual.
                </p>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
