import { useState } from "react";
import { download } from "./download.js";

export interface ResultsDownload {
  readonly exporting: boolean;
  readonly refusal: string | null;
  exportResults(wanted: { readonly run: string } | { readonly batch: string }): Promise<void>;
}

export function useResultsDownload(): ResultsDownload {
  const [exporting, setExporting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  return {
    exporting,
    refusal,
    exportResults: async (wanted) => {
      setExporting(true);
      setRefusal(null);
      setRefusal(await download(`/run-workbook?${new URLSearchParams(wanted)}`));
      setExporting(false);
    },
  };
}
