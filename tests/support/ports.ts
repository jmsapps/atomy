import { createServer } from "node:net";

export async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("could not determine a loopback port")));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

export async function occupyPort(port: number): Promise<() => Promise<void>> {
  const holder = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once("error", reject);
    holder.listen(port, "127.0.0.1", resolve);
  });
  return async () => {
    await new Promise<void>((resolve) => holder.close(() => resolve()));
  };
}
