import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { ToolsProjectSessionApp } from "./ToolsProjectSessionApp.tsx";
import "../../src/shared/styles/index.css";

createRoot(document.getElementById("root")!).render(
  createElement(ToolsProjectSessionApp),
);
