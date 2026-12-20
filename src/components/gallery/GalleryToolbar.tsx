// Presentational only: no service imports. The status union below is structurally
// identical to ManifestStatus from the loader, so App's value is assignable as-is.
type StatusValue = 'fresh' | 'static' | 'cached' | 'not-modified' | 'rate-limited' | 'error';

type StatusTone = 'neutral' | 'live' | 'warning' | 'danger';

interface StatusMeta {
  label: string;
  tone: StatusTone;
}

const STATUS_META: Record<StatusValue, StatusMeta> = {
  fresh: { label: 'Live', tone: 'live' },
  static: { label: 'Static', tone: 'neutral' },
  cached: { label: 'Cached', tone: 'neutral' },
  'not-modified': { label: 'Tidak berubah', tone: 'neutral' },
  'rate-limited': { label: 'Rate Limited', tone: 'warning' },
  error: { label: 'Error', tone: 'danger' },
};

export interface FolderTab {
  id: string;
  label: string;
  count: number;
}

export interface GalleryToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  folderTabs: FolderTab[];
  activeFolder: string;
  onFolderChange: (folder: string) => void;
  status: StatusValue;
  totalItems: number;
  filteredCount: number;
  onRefresh: () => void;
  isRefreshing: boolean;
  selectionMode: boolean;
  onToggleSelectionMode: () => void;
  selectedCount: number;
}

export function GalleryToolbar({
  query,
  onQueryChange,
  folderTabs,
  activeFolder,
  onFolderChange,
  status,
  totalItems,
  filteredCount,
  onRefresh,
  isRefreshing,
  selectionMode,
  onToggleSelectionMode,
  selectedCount,
}: GalleryToolbarProps) {
  const meta = STATUS_META[status];

  return (
    <div className="toolbar">
      <div className="toolbar__main">
        <div className="search">
          <svg className="search__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M16.5 16.5 21 21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            className="search__input"
            type="search"
            aria-label="Cari nama atau path"
            placeholder="Cari nama atau path…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="search__clear"
              onClick={() => onQueryChange('')}
              aria-label="Hapus pencarian"
            >
              ×
            </button>
          )}
        </div>

        <button type="button" className="btn btn--refresh" onClick={onRefresh} disabled={isRefreshing}>
          {isRefreshing ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Mengecek…
            </>
          ) : (
            'Cek Update GitHub'
          )}
        </button>

        <button
          type="button"
          className={`btn btn--select${selectionMode ? ' btn--selecting' : ''}`}
          aria-pressed={selectionMode}
          onClick={onToggleSelectionMode}
        >
          {selectionMode ? 'Selesai Memilih' : 'Pilih'}
          {selectedCount > 0 && <span className="btn__badge">{selectedCount}</span>}
        </button>
      </div>

      <div className="toolbar__filters">
        <div className="chips" role="group" aria-label="Filter folder">
          {folderTabs.map((tab) => {
            const active = tab.id === activeFolder;
            return (
              <button
                key={tab.id}
                type="button"
                className={`chip${active ? ' chip--active' : ''}`}
                aria-pressed={active}
                onClick={() => onFolderChange(tab.id)}
              >
                {tab.label}
                <span className="chip__count">{tab.count}</span>
              </button>
            );
          })}
        </div>

        <div className="toolbar__meta">
          <span className={`status status--${meta.tone}`}>
            <span className="status__dot" aria-hidden="true" />
            {meta.label}
          </span>
          <span className="counter">Menampilkan {filteredCount} dari {totalItems}</span>
        </div>
      </div>
    </div>
  );
}
