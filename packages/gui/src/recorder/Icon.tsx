const PATHS = {
  logo: "M3 19 11 4Q12 2 13 4L21 19M7 13h10M12 17v3",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  left: "M15 6l-6 6 6 6",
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
