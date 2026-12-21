declare global {
  interface Window {
    __atomySetMode?: (mode: string) => string;
    __atomyTeardown?: () => void;
    __atomyChromeState?: () => {
      mounted: boolean;
      hosts: number;
      dock: string;
      expanded: boolean;
      mode: string;
      reachable: boolean;
    };
  }
}

export {};
