import { formatBytes } from '../../contracts/manifest.ts';

export type SelectionDownloadStatus = 'idle' | 'running' | 'aborted' | 'error';

export interface SelectionDownloadState {
  status: SelectionDownloadStatus;
  currentIndex: number;
  total: number;
  currentName: string;
  completedCount: number;
  errorMessage: string | null;
}

export interface SelectionBarProps {
  selectedCount: number;
  maxSelectable: number;
  selectedBytes: number;
  onSelectVisible: () => void;
  onClear: () => void;
  onDownload: () => void;
  onCancelDownload: () => void;
  onRetryFailed: () => void;
  failedCount: number;
  download: SelectionDownloadState;
  notice: string | null;
  onDismissNotice: () => void;
}

/**
 * Presentational bottom bar for the multi-select download flow. It renders the
 * queue state handed to it by App and never touches fetch, blob URLs or the DOM.
 */
export function SelectionBar({
  selectedCount,
  maxSelectable,
  selectedBytes,
  onSelectVisible,
  onClear,
  onDownload,
  onCancelDownload,
  onRetryFailed,
  failedCount,
  download,
  notice,
  onDismissNotice,
}: SelectionBarProps) {
  const running = download.status === 'running';
  const percent = download.total > 0
    ? Math.max(0, Math.min(100, Math.round((download.completedCount / download.total) * 100)))
    : 0;

  return (
    <div className="selection-bar" role="region" aria-label="Unduh banyak frame">
      <div className="selection-bar__inner">
        <div className="selection-bar__info">
          <p className="selection-bar__summary">
            {selectedCount} / {maxSelectable} dipilih • {formatBytes(selectedBytes)}
          </p>

          {running && (
            <div className="selection-bar__progress-wrap">
              <p className="selection-bar__progress-text">
                Mengunduh {download.currentIndex} / {download.total}:{' '}
                <span className="selection-bar__current-name">{download.currentName}</span>
              </p>
              <div
                className="selection-bar__progress"
                role="progressbar"
                aria-label="Progres unduhan"
                aria-valuemin={0}
                aria-valuemax={download.total}
                aria-valuenow={download.completedCount}
              >
                <span className="selection-bar__progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <p className="selection-bar__hint">
                Jika browser meminta izin unduh banyak file, pilih Izinkan.
              </p>
            </div>
          )}

          {notice !== null && (
            <p className="selection-bar__notice" role="status">
              <span>{notice}</span>
              <button
                type="button"
                className="selection-bar__dismiss"
                onClick={onDismissNotice}
                aria-label="Tutup pemberitahuan"
              >
                ×
              </button>
            </p>
          )}

          {download.status === 'error' && download.errorMessage !== null && (
            <p className="selection-bar__error" role="alert">
              {download.errorMessage}
            </p>
          )}
        </div>

        <div className="selection-bar__actions">
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onSelectVisible}
            disabled={running}
          >
            Pilih yang Tampil
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onClear}
            disabled={running || selectedCount === 0}
          >
            Bersihkan
          </button>
          {failedCount > 0 && !running && (
            <button type="button" className="btn" onClick={onRetryFailed}>
              Coba Ulang ({failedCount} gagal)
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={onDownload}
            disabled={selectedCount === 0 || running}
          >
            Unduh ({selectedCount})
          </button>
          {running && (
            <button type="button" className="btn btn--ghost" onClick={onCancelDownload}>
              Batalkan
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
