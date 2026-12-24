import type { ReactNode } from "react";
import { Icon } from "../recorder/Icon.js";

export function BackLink({ children, onClick }: { children: string; onClick(): void }): ReactNode {
  return (
    <button type="button" className="link back" onClick={onClick}>
      <Icon name="back" />
      {children}
    </button>
  );
}
