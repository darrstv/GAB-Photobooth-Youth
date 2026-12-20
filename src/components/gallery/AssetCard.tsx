import { useState } from 'react';
import type { OverlayAsset } from '../../contracts/manifest.ts';
import { formatBytes } from '../../contracts/manifest.ts';
import { withCacheBust } from '../../services/github/urlBuilder.ts';

export interface AssetCardProps {
  asset: OverlayAsset;
  onOpen: () => void;
}

export function AssetCard({ asset, onOpen }: AssetCardProps) {
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);

  // First paint follows the frozen src rule; retries force a fresh cache-busted URL.
  // withCacheBust only reads the first 8 chars, so the retry marker goes in front.
  const src = retry === 0 && asset.thumbUrl
    ? asset.thumbUrl
    : withCacheBust(asset.rawUrl, retry === 0 ? asset.sha : `r${retry}-${asset.sha}`);

  const handleRetry = () => {
    setFailed(false);
    setRetry((n) => n + 1);
  };

  return (
    <article className="asset-card">
      <div className="asset-card__media">
        {failed ? (
          <div className="asset-fallback">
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
          <button type="button" className="asset-card__open" onClick={onOpen} aria-label={`Buka ${asset.name}`}>
            <img
              className="asset-card__img"
              src={src}
              alt={asset.name}
              width={1080}
              height={1920}
              loading="lazy"
              decoding="async"
              onError={() => setFailed(true)}
            />
          </button>
        )}

        {!failed && (
          <div className="asset-card__badges">
            {asset.sizeBytes > 8_388_608 && (
              <span className="badge badge--size" title={`${formatBytes(asset.sizeBytes)} — ukuran besar`}>Besar</span>
            )}
            {asset.isSuspectLfs && (
              <span className="badge badge--lfs" title="Kemungkinan pointer Git LFS">LFS?</span>
            )}
          </div>
        )}
      </div>

      <div className="asset-card__footer">
        <span className="asset-card__name" title={asset.name}>{asset.name}</span>
        <span className="asset-card__size">{formatBytes(asset.sizeBytes)}</span>
      </div>
    </article>
  );
}
