import type { PanelScreen, PanelView } from "@atomy/core";
import { useEffect, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import logo from "../../../../designs/brand/atomy-logo.svg";
import { connect, send, useView } from "./channel";
import { FormProvider, useAct } from "./form";
import { Icon } from "./Icon";
import "./recorder.css";
import { ConnectValuesFields, readAnswers } from "../workspace/ConnectValuesForm";
import { VaultNotice } from "../workspace/VaultNotice";
import { Check } from "./screens/Check";
import { Credential, enteredValue } from "./screens/Credential";
import { Insert } from "./screens/Insert";
import { Review } from "./screens/Review";
import { Step } from "./screens/Step";
import { Idle, Timeline } from "./screens/Timeline";

function Body({ view }: { view: PanelView }): ReactNode {
  const act = useAct();
  const { screen } = view;
  switch (screen.id) {
    case "idle":
      return <Idle view={view} recordings={screen.recordings} />;
    case "timeline":
      return <Timeline view={view} screen={screen} />;
    case "check":
      return <Check screen={screen} />;
    case "insert":
      return <Insert screen={screen} />;
    case "step":
      return <Step screen={screen} />;
    case "review":
      return <Review screen={screen} failed={view.error !== null} />;
    case "stopped":
      return (
        <>
          <p className="notice bad">
            Action {screen.insertion.operationNumber} · {screen.insertion.instruction}
            <br />
            {screen.insertion.reason}
          </p>
          <p>Capture is paused. Fix the page, then resume recording.</p>
          <small>No actions added.</small>
        </>
      );
    case "preparing":
      return <p role="status">Capture is off while Atomy runs this block.</p>;
    case "credential":
      return <Credential screen={screen} />;
    case "connect":
      return (
        <>
          <small>{screen.note}</small>
          <VaultNotice
            vault={screen.vault}
            busy={screen.busy}
            onUnlock={() => act("unlock")}
            onCheckAgain={() => act("check-vault")}
          />
          <ConnectValuesFields
            requests={screen.requests}
            required
            disabled={screen.busy || screen.vault.state !== "ready"}
          />
          {screen.requests.length === 0 && screen.vault.state === "ready" && <p>These values are connected.</p>}
        </>
      );
    case "unfinished":
      return (
        <>
          <p>
            Step {screen.number} has {screen.summary}. {screen.earlier}
          </p>
          <button type="button" className="danger" onClick={() => act("discard")}>
            Discard these operations
          </button>
        </>
      );
    case "empty":
      return <p>No steps have been recorded yet.</p>;
  }
}

const SAVE_LABELS = { fill: "Save and fill", link: "Save to vault", restore: "Save and insert" } as const;

interface FooterButton {
  readonly label: string;
  readonly run: (form: HTMLFormElement) => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

interface FooterActions {
  readonly secondary: readonly FooterButton[];
  readonly primary: FooterButton | null;
}

function footerFor(view: PanelView, act: (action: string) => void): FooterActions {
  const cancel: FooterButton = { label: "Cancel", run: () => act("cancel") };
  const confirm = (label: string, disabled = false): FooterButton => ({
    label,
    disabled,
    run: () => act("confirm"),
  });
  const screen: PanelScreen = view.screen;
  switch (screen.id) {
    case "idle":
      return { secondary: [], primary: { label: "Record", run: () => send({ type: "record" }) } };
    case "timeline": {
      const secondary = [{ label: "Stop", run: () => send({ type: "stop" }) }];
      return view.activity === "paused"
        ? { secondary, primary: { label: "Resume", run: () => send({ type: "resume" }) } }
        : {
            secondary,
            primary: {
              label: "Save Step",
              disabled: screen.operations.length === 0,
              run: () => send({ type: "save-step" }),
            },
          };
    }
    case "check":
      return { secondary: [cancel], primary: confirm("Add check", !screen.canAdd) };
    case "insert":
      return { secondary: [cancel], primary: confirm("Insert", screen.selected === null) };
    case "stopped":
      return { secondary: [{ ...cancel, label: "Cancel recording" }], primary: confirm("Resume") };
    case "preparing":
      return { secondary: [{ label: "Cancel", run: () => act("cancel-setup") }], primary: null };
    case "credential":
      return {
        secondary: [cancel],
        primary:
          screen.mode === "use"
            ? null
            : {
                label: screen.busy ? "Saving…" : SAVE_LABELS[screen.purpose],
                disabled: screen.busy || screen.vault.state !== "ready",
                run: (form) => send({ type: "save-value", token: view.token, ...enteredValue(form) }),
              },
      };
    case "connect":
      return {
        secondary: [{ label: "Cancel setup", run: () => act("cancel-setup") }],
        primary: {
          label: screen.busy ? "Connecting…" : "Confirm and continue",
          disabled: screen.busy || screen.vault.state !== "ready",
          run: (form) => send({ type: "connect-values", token: view.token, answers: readAnswers(form, screen.requests) }),
        },
      };
    case "step":
      return {
        secondary: [cancel],
        primary: confirm(
          screen.editing ? "Save changes" : "Save Step",
          screen.block?.on === true && (screen.block.name.trim() === "" || screen.block.remedy !== null),
        ),
      };
    case "unfinished":
      return { secondary: [{ ...cancel, label: "Continue recording" }], primary: confirm("Save Step") };
    case "empty":
      return {
        secondary: [{ label: "Discard", danger: true, run: () => act("discard") }],
        primary: { label: "Resume", run: () => act("resume") },
      };
    case "review":
      return {
        secondary: [
          ...(screen.canResume ? [{ label: "Resume", run: () => act("resume") }] : []),
          { label: "Discard", danger: true, run: () => act("ask-discard") },
        ],
        primary: confirm(
          screen.saving ? "Saving…" : "Save",
          screen.saving || screen.missing !== null || screen.remedy !== null || screen.blockers.length > 0,
        ),
      };
  }
}

function focusScreen(): void {
  (document.querySelector<HTMLElement>("[data-first-field]") ?? document.getElementById("title"))?.focus();
}

function Panel({ view }: { view: PanelView }) {
  const act = useAct();
  const { secondary, primary } = footerFor(view, act);
  useEffect(() => {
    document.querySelector("article")?.scrollTo(0, 0);
    focusScreen();
  }, [view.token]);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (primary !== null && primary.disabled !== true) primary.run(event.currentTarget);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    send({ type: "escape" });
  };

  return (
    <form className="panel" onSubmit={onSubmit} onKeyDown={onKeyDown}>
      <header className="split">
        <img className="brand" src={logo} alt="Atomy" />
        <span className="badge">{view.badge}</span>
        <button
          type="button"
          className="ghost compact"
          aria-label="Collapse panel"
          aria-expanded="true"
          onClick={() => send({ type: "collapse" })}
        >
          <Icon name="right" />
        </button>
      </header>
      <article className="stack" key={view.token}>
        <h2 id="title" tabIndex={-1}>
          {view.title}
        </h2>
        {view.error !== null && (
          <p className="notice bad" role="alert">
            {view.error}
          </p>
        )}
        <Body view={view} />
      </article>
      <footer className="flex">
        {secondary.map((button) => (
          <button
            type="button"
            key={button.label}
            className={button.danger === true ? "ghost danger" : "ghost"}
            onClick={(event) => button.run(event.currentTarget.form!)}
          >
            {button.label}
          </button>
        ))}
        <span className="grow" />
        {primary !== null && (
          <button type="submit" className="primary" disabled={primary.disabled}>
            {primary.label}
          </button>
        )}
      </footer>
    </form>
  );
}

function PanelSurface() {
  const view = useView("panel");
  if (view === null) return null;
  return (
    <FormProvider view={view}>
      <Panel view={view} />
    </FormProvider>
  );
}

createRoot(document.getElementById("root")!).render(<PanelSurface />);
connect(focusScreen);
