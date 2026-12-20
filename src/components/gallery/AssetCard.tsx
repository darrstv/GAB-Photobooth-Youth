import { useState } from 'react';
import type { MouseEvent } from 'react';
import type { OverlayAsset } from '../../contracts/manifest.ts';
import { formatBytes, LARGE_FILE_BYTES } from '../../contracts/manifest.ts';
import {
  imageStageOnRetry,
  initialImageStage,
  nextImageStageOnError,
  type ImageStage,
} from './imageFallback.ts';
import { withCacheBust } from '../../services/github/urlBuilder.ts';
import { cardDimensionsForFolder } from './aspect.ts';

// Evaluated once. Vite sets BASE_URL to './' in production and '/' in dev.
const BASE = import.meta.env.BASE_URL || '/';
function withBase(relativePath: string): string {
  const base = BASE.endsWith('/') ? BASE : `${BASE}/`;
  return `${base}${relativePath.replace(/^\/+/, '')}`;
}

export interface AssetCardProps {
  asset: OverlayAsset;
  onOpen: () => void;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
}

export function AssetCard({ asset, onOpen, selectionMode, selected, onToggleSelect }: AssetCardProps) {
  const hasThumb = asset.thumbUrl !== undefined;
  const { width, height } = cardDimensionsForFolder(asset.folder);
  const [stage, setStage] = useState<ImageStage>(() => initialImageStage(hasThumb));
  const [attempt, setAttempt] = useState(0);

  // First paint uses the small local thumbnail when available. A failed thumbnail
  // escalates to the full raw image on the first retry; later retries keep hitting
  // the full source with a fresh cache-bust marker.
  // withCacheBust only reads the first 8 chars, so the retry marker goes in front.
  const src = stage === 'thumb' && asset.thumbUrl
    ? withBase(asset.thumbUrl)
    : withCacheBust(asset.rawUrl, attempt === 0 ? asset.sha : `r${attempt}-${asset.sha}`);

  const handleRetry = () => {
    setStage(imageStageOnRetry({ hasThumb }));
    setAttempt((n) => n + 1);
  };

  // In selection mode the media button toggles the selection instead of opening
  // the lightbox. The card itself is a mouse convenience; the button remains the
  // keyboard-reachable control.
  const handleMediaClick = () => {
    if (selectionMode) onToggleSelect();
    else onOpen();
  };

  const stopIfSelecting = (event: MouseEvent) => {
    if (selectionMode) event.stopPropagation();
  };

  return (
    <article
      className={`asset-card${selectionMode && selected ? ' asset-card--selected' : ''}`}
      onClick={selectionMode ? onToggleSelect : undefined}
    >
      <div className="asset-card__media">
        {stage === 'failed' ? (
          <div className="asset-fallback">
            <p className="asset-fallback__title">{asset.name}</p>
            <p className="asset-fallback__msg">Gambar gagal dimuat.</p>
            {asset.isSuspectLfs && (
              <p className="asset-fallback__lfs">
                File ini terdeteksi sebagai pointer Git LFS. Buka raw untuk melihat isinya.
              </p>
            )}
            <div className="asset-fallback__actions">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={(event) => {
                  stopIfSelecting(event);
                  handleRetry();
                }}
              >
                Coba Lagi
              </button>
              <a
                className="btn btn--ghost"
                href={asset.rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={stopIfSelecting}
              >
                Buka Raw
              </a>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="asset-card__open"
            onClick={(event) => {
              // The card-level handler would otherwise toggle twice.
              if (selectionMode) event.stopPropagation();
              handleMediaClick();
            }}
            aria-pressed={selectionMode ? selected : undefined}
            aria-label={
              selectionMode
                ? selected
                  ? `Batalkan pilihan ${asset.name}`
                  : `Pilih ${asset.name}`
                : `Buka ${asset.name}`
            }
          >
            <img
              className="asset-card__img"
              src={src}
              alt={asset.name}
              width={width}
              height={height}
              loading="lazy"
              decoding="async"
              onError={() =>
                setStage(nextImageStageOnError({ stage, hasThumb, isSuspectLfs: asset.isSuspectLfs }))
              }
            />
          </button>
        )}

        {selectionMode && (
          <span
            className={`asset-card__check${selected ? ' asset-card__check--on' : ''}`}
            aria-hidden="true"
          >
            {selected ? '✓' : ''}
          </span>
        )}

        {stage !== 'failed' && (
          <div className="asset-card__badges">
            {asset.sizeBytes > LARGE_FILE_BYTES && (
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
