import type { BundleAnswers, BundleContents, BundleReceipt, BundleReply, BundleReview } from "@atomy/core";

async function ask<Result>(address: string, init?: RequestInit): Promise<BundleReply<Result>> {
  try {
    const response = await fetch(`/project-bundle/${address}`, init);
    return (await response.json()) as BundleReply<Result>;
  } catch {
    return { error: "Atomy did not answer. Check that it is running, then try again." };
  }
}

export const readContents = (): Promise<BundleReply<BundleContents>> => ask("contents");

export const contentsAddress = (basis: string): string => `/project-bundle/download?${new URLSearchParams({ basis })}`;

export const openBundle = (file: File): Promise<BundleReply<BundleReview>> =>
  ask(`open?${new URLSearchParams({ name: file.name })}`, { method: "POST", body: file });

export const supplyEarlier = (id: string, file: File): Promise<BundleReply<BundleReview>> =>
  ask(`supply?${new URLSearchParams({ id })}`, { method: "POST", body: file });

export const reviewAnswers = (id: string, basis: string | null, answers: BundleAnswers): Promise<BundleReply<BundleReview>> =>
  ask(`review?${new URLSearchParams({ id })}`, { method: "POST", body: JSON.stringify({ ...answers, basis }) });

export const commitImport = (id: string, basis: string, answers: BundleAnswers): Promise<BundleReply<BundleReceipt>> =>
  ask(`commit?${new URLSearchParams({ id })}`, { method: "POST", body: JSON.stringify({ ...answers, basis }) });
