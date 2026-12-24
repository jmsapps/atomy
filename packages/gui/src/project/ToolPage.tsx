import type { ReactNode } from "react";
import { BackLink } from "../ui/BackLink.js";

export function ToolPage({ back, onBack, title, subtitle, actions, narrow = true, children }: {
  back: string;
  onBack(): void;
  title?: string;
  subtitle?: string | undefined;
  actions?: ReactNode;
  narrow?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div className={`container${narrow ? " narrow" : ""}`}>
      <BackLink onClick={onBack}>{back}</BackLink>
      {title !== undefined && (
        <div className="split page-title">
          <div>
            <h1>{title}</h1>
            {subtitle !== undefined && <small>{subtitle}</small>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}
