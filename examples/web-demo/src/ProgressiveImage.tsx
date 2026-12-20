import { useEffect, useState, type CSSProperties } from "react";

/** Props for {@link ProgressiveImage}. */
export interface ProgressiveImageProps {
  /** Image source URL. */
  src: string;
  /** Responsive candidate set, e.g. `"img-400.webp 400w, img-800.webp 800w"`. */
  srcSet?: string;
  /** Responsive `sizes` hint. */
  sizes?: string;
  /** Required alternative text. */
  alt: string;
  /** Natural width; sets the reserved box so layout does not shift. */
  width: number;
  /** Natural height; sets the reserved box so layout does not shift. */
  height: number;
  /** Load eagerly with high fetch priority (use only for above-the-fold media). */
  priority?: boolean;
  /** Accessible fallback URL used when the primary source fails. */
  fallbackSrc?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * Responsive image that reserves its dimensions, lazy-loads below-the-fold
 * media, and shows an accessible retry/fallback state when loading fails.
 */
export function ProgressiveImage({
  src,
  srcSet,
  sizes,
  alt,
  width,
  height,
  priority = false,
  fallbackSrc,
  className,
  style,
}: ProgressiveImageProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setFailed(false);
    setUseFallback(false);
    setLoaded(false);
  }, [src, attempt]);

  const source = useFallback && fallbackSrc ? fallbackSrc : src;
  const box: CSSProperties = {
    aspectRatio: `${width} / ${height}`,
    display: "block",
    overflow: "hidden",
    position: "relative",
    ...style,
  };

  return (
    <span className={className} style={box}>
      {failed ? (
        <span
          role="group"
          aria-label={`Image failed to load: ${alt}`}
          style={{ alignItems: "center", display: "flex", flexDirection: "column", gap: "0.5rem", height: "100%", justifyContent: "center", padding: "0.5rem", textAlign: "center" }}
        >
          <span style={{ color: "#555", fontSize: "0.875rem" }}>{alt} could not be loaded.</span>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Retry image
          </button>
        </span>
      ) : (
        <img
          key={`${source}-${attempt}`}
          src={source}
          srcSet={useFallback ? undefined : srcSet}
          sizes={useFallback ? undefined : sizes}
          alt={alt}
          width={width}
          height={height}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (fallbackSrc && !useFallback) setUseFallback(true);
            else setFailed(true);
          }}
          style={{ height: "100%", width: "100%", objectFit: "cover", opacity: loaded ? 1 : 0, transition: "opacity 150ms ease-in" }}
        />
      )}
    </span>
  );
}
