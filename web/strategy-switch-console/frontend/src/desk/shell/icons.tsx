
const PATHS = {
  overview: "M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-6H9v6H5a1 1 0 01-1-1z",
  accounts: "M6.5 5h11a3 3 0 013 3v8a3 3 0 01-3 3h-11a3 3 0 01-3-3V8a3 3 0 013-3zM3.5 10h17M7.5 15h4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
  eyeOff: "M3 3l18 18M10.6 10.6A3 3 0 0012 15a3 3 0 002.4-1.2M9.9 5.2A10.6 10.6 0 0112 5c6.5 0 10 7 10 7a17.6 17.6 0 01-3.2 4.1M6.3 6.4C3.5 8.2 2 12 2 12s3.5 7 10 7a10.5 10.5 0 004.2-.9",
} as const;

/** Line icons drawn with currentColor; decorative, the label carries the meaning. */
export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="mrd-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
