/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GalleryManifest, OverlayAsset } from './contracts/manifest.ts';
import type { ManifestStatus } from './services/github/manifestLoader.ts';
import { createManifestLoader } from './services/github/manifestLoader.ts';
import { MAX_BATCH_DOWNLOAD, downloadBatchAssets } from './services/download/assetDownloader.ts';
import { GalleryToolbar } from './components/gallery/GalleryToolbar.tsx';
import type { FolderTab } from './components/gallery/GalleryToolbar.tsx';
import { GalleryGrid } from './components/gallery/GalleryGrid.tsx';
import { SelectionBar } from './components/gallery/SelectionBar.tsx';
import { LightboxModal } from './components/lightbox/LightboxModal.tsx';

const PAGE_SIZE = 12;

type BatchStatus = 'idle' | 'running' | 'aborted' | 'error';

interface BatchDownloadState {
  status: BatchStatus;
  currentIndex: number;
  total: number;
  currentName: string;
  completedCount: number;
  failedCount: number;
  errorMessage: string | null;
}

function freshBatchState(): BatchDownloadState {
  return {
    status: 'idle',
    currentIndex: 0,
    total: 0,
    currentName: '',
    completedCount: 0,
    failedCount: 0,
    errorMessage: null,
  };
}

// Evaluated once. Vite sets BASE_URL to './' in production and '/' in dev.
const BASE = import.meta.env.BASE_URL || '/';
function withBase(relativePath: string): string {
  const base = BASE.endsWith('/') ? BASE : `${BASE}/`;
  return `${base}${relativePath.replace(/^\/+/, '')}`;
}

function matchesFilter(asset: OverlayAsset, query: string, folder: string): boolean {
  if (folder !== 'all' && asset.folder !== folder) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return asset.name.toLowerCase().includes(needle) || asset.path.toLowerCase().includes(needle);
}

export default function App() {
  // Created once — never on every render.
  const [loader] = useState(() => createManifestLoader({ manifestUrl: withBase('manifest.json') }));

  const [manifest, setManifest] = useState<GalleryManifest | null>(null);
  const [status, setStatus] = useState<ManifestStatus>('static');
  const [query, setQuery] = useState('');
  const [activeFolder, setActiveFolder] = useState('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [batchDownload, setBatchDownload] = useState<BatchDownloadState>(freshBatchState);
  const [lastFailedIds, setLastFailedIds] = useState<string[]>([]);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchTokenRef = useRef(0);

  useEffect(() => {
    let active = true;
    loader.loadStatic()
      .then((result) => {
        if (!active) return;
        setManifest(result.manifest);
        setStatus(result.status);
      })
      .catch(() => {
        if (active) setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [loader]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, activeFolder]);

  // A batch still running at unmount must be cancelled, and its late resolution
  // must never write state back into a dead tree.
  useEffect(() => () => {
    batchTokenRef.current += 1;
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
  }, []);

  const items = manifest?.items ?? [];

  const folderTabs = useMemo<FolderTab[]>(() => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.folder, (counts.get(item.folder) ?? 0) + 1);
    const perFolder = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([folder, count]) => ({ id: folder, label: folder, count }));
    return [{ id: 'all', label: 'Semua', count: items.length }, ...perFolder];
  }, [items]);

  const filtered = useMemo(
    () => items.filter((item) => matchesFilter(item, query, activeFolder)),
    [items, query, activeFolder],
  );

  const selectedBytes = useMemo(() => {
    let total = 0;
    for (const item of items) {
      if (selectedIds.has(item.id)) total += item.sizeBytes;
    }
    return total;
  }, [items, selectedIds]);

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      const result = await loader.refreshFromGitHub();
      setManifest(result.manifest);
      setStatus(result.status);
    } catch {
      setStatus('error');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleShowMore = () => setVisibleCount((current) => current + PAGE_SIZE);
  const clearFilters = () => {
    setQuery('');
    setActiveFolder('all');
  };

  const toggleSelectionMode = () => {
    // Leaving (or entering) selection mode cancels any running batch and starts
    // from a clean selection.
    batchTokenRef.current += 1;
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    setSelectionMode((current) => !current);
    setSelectedIds(new Set());
    setSelectionNotice(null);
    setLastFailedIds([]);
    setBatchDownload(freshBatchState());
  };

  const toggleSelect = (asset: OverlayAsset) => {
    if (selectedIds.has(asset.id)) {
      const next = new Set(selectedIds);
      next.delete(asset.id);
      setSelectedIds(next);
      return;
    }
    if (selectedIds.size >= MAX_BATCH_DOWNLOAD) {
      setSelectionNotice('Maksimal 20 foto per sekali unduh');
      return;
    }
    const next = new Set(selectedIds);
    next.add(asset.id);
    setSelectedIds(next);
  };

  const selectVisible = () => {
    const next = new Set(selectedIds);
    let skipped = false;
    for (const asset of filtered.slice(0, visibleCount)) {
      if (next.has(asset.id)) continue;
      if (next.size >= MAX_BATCH_DOWNLOAD) {
        skipped = true;
        break;
      }
      next.add(asset.id);
    }
    setSelectedIds(next);
    setSelectionNotice(skipped ? 'Maksimal 20 foto per sekali unduh' : null);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionNotice(null);
    setLastFailedIds([]);
    setBatchDownload((prev) => ({
      ...prev,
      status: prev.status === 'running' ? prev.status : 'idle',
      failedCount: 0,
      errorMessage: null,
    }));
  };

  const startDownload = async (assets: OverlayAsset[]) => {
    if (assets.length === 0 || batchDownload.status === 'running') return;
    if (assets.length > MAX_BATCH_DOWNLOAD) {
      setSelectionNotice('Maksimal 20 foto per sekali unduh');
      return;
    }

    const token = batchTokenRef.current + 1;
    batchTokenRef.current = token;
    const controller = new AbortController();
    batchAbortRef.current = controller;

    setSelectionNotice(null);
    setBatchDownload({
      status: 'running',
      currentIndex: 0,
      total: assets.length,
      currentName: assets[0]?.name ?? '',
      completedCount: 0,
      failedCount: 0,
      errorMessage: null,
    });

    try {
      const result = await downloadBatchAssets(assets, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (batchTokenRef.current !== token) return;
          setBatchDownload({
            status: 'running',
            currentIndex: progress.currentIndex,
            total: progress.total,
            currentName: progress.currentAsset.name,
            completedCount: progress.completedCount,
            failedCount: progress.failedCount,
            errorMessage: null,
          });
        },
      });

      if (batchTokenRef.current !== token) return;
      batchAbortRef.current = null;

      const succeeded = new Set(result.succeededIds);
      const remaining = new Set(selectedIds);
      for (const id of succeeded) remaining.delete(id);

      if (result.aborted) {
        // Keep everything not yet downloaded selected so the user can resume.
        setSelectedIds(remaining);
        setLastFailedIds([]);
        setBatchDownload((prev) => ({ ...prev, status: 'aborted', failedCount: 0 }));
        setSelectionNotice('Unduhan dibatalkan.');
        return;
      }

      if (result.failedAssets.length === 0) {
        setSelectedIds(new Set());
        setLastFailedIds([]);
        setBatchDownload((prev) => ({
          ...prev,
          status: 'idle',
          completedCount: result.succeededIds.length,
          failedCount: 0,
        }));
        setSelectionNotice(`${result.succeededIds.length} foto selesai diunduh`);
        return;
      }

      // Only the failed items stay selected, ready for a one-click retry.
      const failedIds = result.failedAssets.map((asset) => asset.id);
      setSelectedIds(new Set(failedIds));
      setLastFailedIds(failedIds);
      setBatchDownload((prev) => ({ ...prev, status: 'idle', failedCount: failedIds.length }));
      setSelectionNotice(
        `${result.succeededIds.length} berhasil, ${failedIds.length} gagal. Coba ulang atau unduh manual.`,
      );
    } catch (error) {
      if (batchTokenRef.current !== token) return;
      batchAbortRef.current = null;
      const message = error instanceof Error ? error.message : String(error);
      setBatchDownload((prev) => ({ ...prev, status: 'error', errorMessage: message }));
      setSelectionNotice(null);
    }
  };

  const cancelDownload = () => {
    // The service settles the in-flight item promptly with `aborted: true`; that
    // resolution keeps the not-yet-downloaded items selected for a resume.
    batchAbortRef.current?.abort();
  };

  const retryFailed = () => {
    const assets = items.filter((item) => lastFailedIds.includes(item.id));
    startDownload(assets);
  };

  const barVisible =
    selectionMode ||
    selectedIds.size > 0 ||
    batchDownload.status === 'running' ||
    batchDownload.status === 'error' ||
    selectionNotice !== null;
  // The lightbox is a modal — never stack the bar over it.
  const showSelectionBar = barVisible && lightboxIndex === null;

  return (
    <div className={`app${showSelectionBar ? ' app--selection-active' : ''}`}>
      <header className="app-header">
        <div className="app-header__inner">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true" />
            <div>
              <h1 className="brand__title">Galeri Frame</h1>
              <p className="brand__subtitle">Arsip frame photobooth · 1080 × 1920</p>
            </div>
          </div>
        </div>
      </header>

      <GalleryToolbar
        query={query}
        onQueryChange={setQuery}
        folderTabs={folderTabs}
        activeFolder={activeFolder}
        onFolderChange={setActiveFolder}
        status={status}
        totalItems={items.length}
        filteredCount={Math.min(visibleCount, filtered.length)}
        onRefresh={handleRefresh}
        isRefreshing={isRefreshing}
        selectionMode={selectionMode}
        onToggleSelectionMode={toggleSelectionMode}
        selectedCount={selectedIds.size}
      />

      <main className="page">
        {manifest === null ? (
          <div className="loading" role="status">Memuat galeri…</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <h2 className="empty-state__title">Tidak ada frame yang cocok</h2>
            <p className="empty-state__hint">Coba kata kunci lain atau pilih folder berbeda.</p>
            <button type="button" className="btn btn--primary empty-state__action" onClick={clearFilters}>
              Hapus filter
            </button>
          </div>
        ) : (
          <GalleryGrid
            assets={filtered}
            activeFolder={activeFolder}
            totalCount={filtered.length}
            visibleCount={visibleCount}
            onShowMore={handleShowMore}
            onOpen={(index) => setLightboxIndex(index)}
            selectionMode={selectionMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
          />
        )}
      </main>

      {lightboxIndex !== null && filtered.length > 0 && (
        <LightboxModal
          assets={filtered}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onNavigate={(nextIndex) => setLightboxIndex(nextIndex)}
        />
      )}

      {showSelectionBar && (
        <SelectionBar
          selectedCount={selectedIds.size}
          maxSelectable={MAX_BATCH_DOWNLOAD}
          selectedBytes={selectedBytes}
          onSelectVisible={selectVisible}
          onClear={clearSelection}
          onDownload={() => startDownload(items.filter((item) => selectedIds.has(item.id)))}
          onCancelDownload={cancelDownload}
          onRetryFailed={retryFailed}
          failedCount={lastFailedIds.length}
          download={batchDownload}
          notice={selectionNotice}
          onDismissNotice={() => setSelectionNotice(null)}
        />
      )}
    </div>
  );
}
