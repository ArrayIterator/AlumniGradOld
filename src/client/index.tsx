import { hydrateRoot } from "react-dom/client";
import { App } from "./App";
import { createAppStore } from "./store";
import type { PageData } from "../shared/types";
import "./style.css";

const page = JSON.parse(document.getElementById("page-data")!.textContent!) as PageData;
export const useAppStore = createAppStore(page.modules);
function ClientApp() {
  const modules = useAppStore((state) => state.modules);
  return <App page={{ ...page, modules }} />;
}
hydrateRoot(document.getElementById("root")!, <ClientApp />);
