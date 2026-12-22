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

declare global {
  interface Window {
    __atomyMenuState?: () => {
      open: boolean;
      head: string;
      left: number;
      top: number;
      right: number;
      bottom: number;
    } | null;
    __atomyConfirmCheck?: () => boolean;
    __atomyCancelMenu?: () => boolean;
    __atomyMenuAction?: (label: string) => boolean;
    __atomyCheckEditor?: () => {
      properties: string[];
      operators: string[];
      expected: string;
      requireOrder: boolean;
    } | null;
    __atomySelectProperty?: (name: string) => boolean;
    __atomySetPickModifier?: (modifier: string) => string;
    __atomyCaptureStatus?: () => string | null;
  }
}
