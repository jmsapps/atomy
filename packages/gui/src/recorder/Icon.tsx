const PATHS = {
  logo: "M3 19 11 4Q12 2 13 4L21 19M7 13h10M12 17v3",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  left: "M15 6l-6 6 6 6",
  up: "M6 15l6-6 6 6",
  back: "M10 5 3 12l7 7M3 12h18",
  add: "M12 4v16M4 12h16",
  run: "M6 4v16l13-8z",
  browser: "M3 4h18v16H3zM3 9h18M6 6.5h1",
  gear: "M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  close: "M6 6l12 12M18 6 6 18",
  undo: "M9 7 4 12l5 5M4 12h10a5 5 0 0 1 5 5v2",
  redo: "M15 7l5 5-5 5M20 12H10a5 5 0 0 0-5 5v2",
  camera: "M3 7h5l1-3h6l1 3h5v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
