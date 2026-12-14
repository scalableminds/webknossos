import type React from "react";

const FLAKE_COUNT = 60;

// A tiny deterministic PRNG, so that the flakes keep their positions across re-renders.
function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const flakes = (() => {
  const random = mulberry32(2512);
  return Array.from({ length: FLAKE_COUNT }, () => {
    const size = 3 + random() * 5;
    return {
      "--flake-left": `${random() * 100}vw`,
      "--flake-size": `${size}px`,
      // Bigger flakes are closer to the viewer: they fall faster and are less transparent.
      "--flake-duration": `${18 - size + random() * 8}s`,
      "--flake-delay": `${-random() * 25}s`,
      "--flake-drift": `${(random() - 0.5) * 120}px`,
      "--flake-opacity": `${0.35 + size / 14}`,
    } as React.CSSProperties;
  });
})();

/**
 * Gently falling snow for the Christmas theme. Purely decorative: it ignores pointer events, is
 * hidden from assistive technology, does not show in the annotation view and respects
 * `prefers-reduced-motion` (see _christmas.less).
 */
export default function Snowfall() {
  return (
    <div className="christmas-snowfall" aria-hidden>
      {flakes.map((style, index) => (
        <span key={index} className="christmas-snowflake" style={style} />
      ))}
    </div>
  );
}
