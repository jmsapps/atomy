import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EditorApp } from "./EditorApp.js";
import "./editor.css";

const container = document.getElementById("root");
if (container === null) throw new Error("missing #root");

const token = new URL(location.href).searchParams.get("token");

function Unauthorized(): ReactNode {
  return (
    <main className="editor-body">
      <h1>Atomy</h1>
      <p className="error" role="alert">
        This page needs the session token printed when the editor started. Reopen the editor using
        the URL shown in the terminal.
      </p>
    </main>
  );
}

createRoot(container).render(
  <StrictMode>{token === null || token === "" ? <Unauthorized /> : <EditorApp token={token} />}</StrictMode>,
);
