import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EditorApp } from "./EditorApp.js";
import "./editor.css";

const container = document.getElementById("root");
if (container === null) throw new Error("missing #root");

function Unauthorized(): ReactNode {
  return (
    <main className="container">
      <h1>
        <img className="brand" src="/atomy-logo.svg" alt="Atomy" />
      </h1>
      <p className="error" role="alert">
        This browser is not signed in to Atomy. Open the link shown in the terminal where Atomy is running.
      </p>
    </main>
  );
}

const root = createRoot(container);
const show = (page: ReactNode): void => root.render(<StrictMode>{page}</StrictMode>);

void fetch("/session").then(
  (response) => show(response.ok ? <EditorApp /> : <Unauthorized />),
  () => show(<Unauthorized />),
);
