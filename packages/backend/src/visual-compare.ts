import { readFile, writeFile } from "node:fs/promises";
import { comparisonVerdict, type PixelComparison } from "@atomy/core";
import type { Page } from "playwright";

export interface ComparisonResult extends PixelComparison {
  /** SHOT-06: where the diff image was written, when there was one to write. */
  readonly diffPath: string | null;
  /** Set when the two images cannot be compared at all. */
  readonly incomparable: string | null;
}

/**
 * SHOT-05 / SHOT-06: compare two PNGs pixel by pixel and write a diff.
 *
 * The decoding happens inside the browser Atomy already drives, through canvas, so
 * comparison needs no image library of its own and reads exactly the pixels a
 * browser would render.
 */
export async function comparePngs(
  page: Page,
  expectedPath: string,
  actualPath: string,
  options: { diffPath?: string; threshold?: number } = {},
): Promise<ComparisonResult> {
  const [expected, actual] = await Promise.all([readFile(expectedPath), readFile(actualPath)]);

  const measured = await page.evaluate(
    async ({ a, b }: { a: string; b: string }) => {
      const load = (data: string): Promise<HTMLImageElement> =>
        new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("the image could not be decoded"));
          image.src = `data:image/png;base64,${data}`;
        });

      const [one, two] = await Promise.all([load(a), load(b)]);
      if (one.width !== two.width || one.height !== two.height) {
        return {
          incomparable: `the images are different sizes (${one.width}×${one.height} and ${two.width}×${two.height})`,
          differing: 0,
          total: 0,
          diff: null as string | null,
        };
      }

      const read = (image: HTMLImageElement): Uint8ClampedArray => {
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };

      const left = read(one);
      const right = read(two);
      const diff = document.createElement("canvas");
      diff.width = one.width;
      diff.height = one.height;
      const context = diff.getContext("2d")!;
      const out = context.createImageData(one.width, one.height);

      let differing = 0;
      for (let index = 0; index < left.length; index += 4) {
        const same =
          left[index] === right[index] &&
          left[index + 1] === right[index + 1] &&
          left[index + 2] === right[index + 2] &&
          left[index + 3] === right[index + 3];
        if (same) {
          // Unchanged pixels stay, dimmed, so the differences stand out.
          out.data[index] = left[index]!;
          out.data[index + 1] = left[index + 1]!;
          out.data[index + 2] = left[index + 2]!;
          out.data[index + 3] = 60;
          continue;
        }
        differing += 1;
        out.data[index] = 255;
        out.data[index + 1] = 0;
        out.data[index + 2] = 0;
        out.data[index + 3] = 255;
      }

      context.putImageData(out, 0, 0);
      return {
        incomparable: null as string | null,
        differing,
        total: (left.length / 4) | 0,
        diff: diff.toDataURL("image/png").split(",")[1] ?? null,
      };
    },
    { a: expected.toString("base64"), b: actual.toString("base64") },
  );

  if (measured.incomparable !== null) {
    return {
      ...comparisonVerdict(0, 0, options.threshold ?? 0),
      matched: false,
      diffPath: null,
      incomparable: measured.incomparable,
    };
  }

  const verdict = comparisonVerdict(measured.differing, measured.total, options.threshold ?? 0);
  let diffPath: string | null = null;
  // A diff is only worth writing when there is a difference to look at.
  if (!verdict.matched && options.diffPath !== undefined && measured.diff !== null) {
    await writeFile(options.diffPath, Buffer.from(measured.diff, "base64"));
    diffPath = options.diffPath;
  }

  return { ...verdict, diffPath, incomparable: null };
}
