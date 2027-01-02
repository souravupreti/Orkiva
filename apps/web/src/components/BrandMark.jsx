export default function BrandMark() {
  return (
    <span className="brand-mark">
      <span className="brand-dot" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="4" cy="4" r="2" fill="white" />
          <circle cx="12" cy="4" r="2" fill="white" fillOpacity="0.85" />
          <circle cx="8" cy="12" r="2.2" fill="white" />
          <path
            d="M5.5 5.4L7.2 10.1M10.5 5.4L8.8 10.1"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </span>
      Orkiva
    </span>
  );
}
