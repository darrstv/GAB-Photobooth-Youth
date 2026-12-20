import type { OverlayAsset } from '../../contracts/manifest.ts';
import { AssetCard } from './AssetCard.tsx';

export interface GalleryGridProps {
  assets: OverlayAsset[];
  totalCount: number;
  visibleCount: number;
  onShowMore: () => void;
  onOpen: (index: number) => void;
}

export function GalleryGrid({ assets, totalCount, visibleCount, onShowMore, onOpen }: GalleryGridProps) {
  const visible = assets.slice(0, visibleCount);
  const remaining = assets.length - visibleCount;

  return (
    <section className="gallery" aria-label="Galeri frame">
      <div className="gallery__grid">
        {visible.map((asset, index) => (
          <AssetCard key={asset.id} asset={asset} onOpen={() => onOpen(index)} />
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
