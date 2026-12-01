import { LuMonitor, LuMoon, LuSun } from "react-icons/lu";
import { Segmented } from "../components/ui";
import { type ColorScheme, useStore } from "../lib/store";

/** Light/dark/system switch; locked when the admin enforces a single scheme. */
export function SchemeToggle() {
  const policy = useStore((s) => s.settings.themePolicy);
  const scheme = useStore((s) => s.colorScheme);
  const set = useStore((s) => s.setColorScheme);
  if (policy !== "all_enabled") {
    return (
      <span
        className="rounded-md bg-slate-100 px-2 py-1 text-[11px] text-slate-500 dark:bg-slate-800"
        title="Locked by administrator"
      >
        {policy === "dark_only" ? "Dark only" : "Light only"}
      </span>
    );
  }
  return (
    <Segmented<ColorScheme>
      size="sm"
      value={scheme}
      onChange={set}
      options={[
        { value: "light", label: <LuSun aria-label="Light" /> },
        { value: "system", label: <LuMonitor aria-label="System" /> },
        { value: "dark", label: <LuMoon aria-label="Dark" /> },
      ]}
    />
  );
}
