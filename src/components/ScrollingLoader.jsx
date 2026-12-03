// From Uiverse.io by andrew-manzyk - https://uiverse.io/andrew-manzyk/unlucky-mouse-21
// MIT License, Copyright (c) andrew-manzyk (Andrew Manzyk)
import './ScrollingLoader.css';

const SEGMENTS = [
  ['0%', '11.11%', '0.42', 0.6],
  ['11.11%', '22.22%', '0.5', 0.7],
  ['22.22%', '33.33%', '0.62', 0.8],
  ['33.33%', '44.44%', '0.72', 0.9],
  ['44.44%', '55.55%', '0.8', 1],
  ['55.55%', '66.66%', '0.72', 0.9],
  ['66.66%', '77.77%', '0.62', 0.8],
  ['77.77%', '88.88%', '0.5', 0.7],
  ['88.88%', '100%', '0.42', 0.6],
];

export default function ScrollingLoader({
  size = 28,
  label = 'Loading',
  className = '',
  ...accessibilityProps
}) {
  return (
    <span
      className={`didwa-scrolling-loader ${className}`.trim()}
      style={{ '--scrolling-loader-size': `${size}px` }}
      role={accessibilityProps['aria-hidden'] ? undefined : 'status'}
      aria-label={label}
      aria-busy="true"
      {...accessibilityProps}
    >
      <span className="didwa-scrolling-loader__visual" aria-hidden="true">
        {SEGMENTS.map(([start, end, scale, opacity], index) => (
          <span
            key={start}
            className={`didwa-scrolling-loader__text didwa-scrolling-loader__text--${index + 1}`}
            style={{
              '--segment-start': start,
              '--segment-end': end,
              '--segment-scale': scale,
              '--segment-opacity': opacity,
            }}
          >
            <span>Loading</span>
          </span>
        ))}
        <span className="didwa-scrolling-loader__line" />
      </span>
    </span>
  );
}
