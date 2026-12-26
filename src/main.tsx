import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource/monocraft/400.css";
import "@fontsource/monocraft/700.css";
import "@fontsource/unifont/400.css";
import "./styles.css";
import "./office.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
