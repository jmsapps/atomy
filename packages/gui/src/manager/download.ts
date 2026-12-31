function fileName(disposition: string | null): string {
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition ?? "")?.[1];
  return encoded === undefined ? "Atomy download" : decodeURIComponent(encoded);
}

export async function download(address: string): Promise<string | null> {
  let response: Response;
  let file: Blob;
  try {
    response = await fetch(address);
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      return error ?? "The file could not be prepared. Try again.";
    }
    file = await response.blob();
  } catch {
    return "The file could not be downloaded. Check that Atomy is running, then try again.";
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName(response.headers.get("content-disposition"));
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}
