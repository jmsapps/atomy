import type { ToastContent } from "@atomy/core";
import { send } from "./channel";
import { Icon } from "./Icon";

function Dismiss() {
  return (
    <button className="ghost compact" aria-label="Dismiss" onClick={() => send({ type: "dismiss-toast" })}>
      <Icon name="close" />
    </button>
  );
}

export function Toast({ toast }: { toast: ToastContent }) {
  switch (toast.kind) {
    case "captured":
      return (
        <div className="toast captured">
          {toast.thumbnail !== null && <img className="thumbnail" src={toast.thumbnail} alt="" />}
          <div className="toast-text">
            <strong>Screenshot captured</strong>
            <small>{toast.caption}</small>
          </div>
          <button className="ghost compact" onClick={() => send({ type: "framing" })}>
            Framing
          </button>
        </div>
      );
    case "saved":
      return (
        <div className="toast saved">
          <div className="split">
            <strong>{toast.title}</strong>
            <Dismiss />
          </div>
          {toast.blocks.map((block) => (
            <small key={block}>{block}</small>
          ))}
          {toast.viewable && <button onClick={() => send({ type: "view-saved" })}>View in Cases</button>}
        </div>
      );
    case "offer":
      return (
        <div className="toast saved">
          <div className="split">
            <strong>Save {toast.fields.join(" and ")} to your vault?</strong>
            <button className="ghost compact" aria-label="Not now" onClick={() => send({ type: "dismiss-offer" })}>
              <Icon name="close" />
            </button>
          </div>
          <small>Your test needs a saved password to sign in again.</small>
          <button className="primary" onClick={() => send({ type: "save-typed" })}>
            Save to vault
          </button>
        </div>
      );
    case "stored":
      return (
        <div className="toast captured stored" role="status">
          <div className="toast-text">
            <strong>✓ {toast.title}</strong>
            <small>{toast.detail}</small>
          </div>
          <Dismiss />
        </div>
      );
    case "failed":
      return (
        <div className="toast captured failed">
          <div className="toast-text">{toast.text}</div>
          <Dismiss />
        </div>
      );
  }
}
