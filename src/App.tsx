/// <reference types="vite/client" />
import { useEffect, useMemo, useState } from 'react';
import type { GalleryManifest, OverlayAsset } from './contracts/manifest.ts';
import type { ManifestStatus } from './services/github/manifestLoader.ts';
import { createManifestLoader } from './services/github/manifestLoader.ts';
import { GalleryToolbar } from './components/gallery/GalleryToolbar.tsx';
import type { FolderTab } from './components/gallery/GalleryToolbar.tsx';
import { GalleryGrid } from './components/gallery/GalleryGrid.tsx';
import { LightboxModal } from './components/lightbox/LightboxModal.tsx';

const PAGE_SIZE = 12;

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

  return (
    <div className="app">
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
    </div>
  );
}
