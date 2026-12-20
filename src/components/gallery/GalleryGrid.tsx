import type { OverlayAsset } from '../../contracts/manifest.ts';
import { AssetCard } from './AssetCard.tsx';
import { aspectClassForFolder } from './aspect.ts';

export interface GalleryGridProps {
  assets: OverlayAsset[];
  activeFolder: string;
  totalCount: number;
  visibleCount: number;
  onShowMore: () => void;
  onOpen: (index: number) => void;
  selectionMode: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleSelect: (asset: OverlayAsset) => void;
}

export function GalleryGrid({
  assets,
  activeFolder,
  totalCount,
  visibleCount,
  onShowMore,
  onOpen,
  selectionMode,
  selectedIds,
  onToggleSelect,
}: GalleryGridProps) {
  const visible = assets.slice(0, visibleCount);
  const remaining = assets.length - visibleCount;

  return (
    <section className="gallery" aria-label="Galeri frame">
      <div className={`gallery__grid ${aspectClassForFolder(activeFolder)}`}>
        {visible.map((asset, index) => (
          <AssetCard
            key={asset.id}
            asset={asset}
            onOpen={() => onOpen(index)}
            selectionMode={selectionMode}
            selected={selectedIds.has(asset.id)}
            onToggleSelect={() => onToggleSelect(asset)}
          />
        ))}
      </div>

      <div className="gallery__footer">
        <p className="gallery__count">{totalCount} file pada filter ini</p>
        {remaining > 0 && (
          <button type="button" className="btn btn--more" onClick={onShowMore}>
            Muat 12 Lagi ({remaining} tersisa)
          </button>
        )}
      </div>
    </section>
  );
}
