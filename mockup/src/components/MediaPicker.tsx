import { useState } from "react";
import { LuCheck, LuSearch } from "react-icons/lu";
import type { MediaItem } from "../lib/fixtures";
import { useStore } from "../lib/store";
import { Badge, Button, cx, Input, Modal, Segmented } from "./ui";

/**
 * Media picker modal. Returns the selected record (never inline base64);
 * the editor stores the attachment path and renders through `/attachments/…`.
 */
export function MediaPicker({
  open,
  onClose,
  onPick,
  accept = "images",
}: {
  open: boolean;
  onClose: () => void;
  onPick: (m: MediaItem) => void;
  accept?: MediaItem["mediaType"] | "all";
}) {
  const media = useStore((s) => s.media);
  const [q, setQ] = useState("");
  const [vis, setVis] = useState<"all" | "pub" | "priv">("all");
  const [sel, setSel] = useState<string | null>(null);
  const rows = media.filter(
    (m) =>
      (accept === "all" || m.mediaType === accept) &&
      (vis === "all" || (vis === "pub") === m.isPub) &&
      m.name.includes(q.toLowerCase()),
  );
  const chosen = media.find((m) => m.id === sel);
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title="Select media"
      description="Inserted as an attachment reference; base64 data URIs are rejected by article.save."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!chosen}
            onClick={() => {
              if (chosen) {
                onPick(chosen);
                onClose();
                setSel(null);
              }
            }}
          >
            Insert
          </Button>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative flex-1">
          <LuSearch className="absolute left-3 top-2.5 text-slate-400" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search files…"
            className="h-9 pl-9"
          />
        </label>
        <Segmented
          size="sm"
          value={vis}
          onChange={setVis}
          options={[
            { value: "all", label: "All" },
            { value: "pub", label: "Public" },
            { value: "priv", label: "Private" },
          ]}
        />
      </div>
      <div className="grid max-h-[55vh] grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-4 lg:grid-cols-6">
        {rows.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setSel(m.id)}
            className={cx(
              "relative overflow-hidden rounded-lg border text-left",
              sel === m.id
                ? "border-brand-600 ring-2 ring-brand-500/30"
                : "border-slate-200 dark:border-slate-800",
            )}
          >
            <img src={m.url} alt={m.altText} className="aspect-[4/3] w-full object-cover" />
            <div className="p-1.5">
              <p className="truncate text-xs">{m.name}</p>
              <Badge tone={m.isPub ? "emerald" : "amber"}>{m.isPub ? "pub" : "priv"}</Badge>
            </div>
            {sel === m.id && (
              <span className="absolute right-1.5 top-1.5 rounded-full bg-brand-600 p-1 text-white">
                <LuCheck size={12} />
              </span>
            )}
          </button>
        ))}
        {rows.length === 0 && (
          <p className="col-span-full p-8 text-center text-sm text-slate-500">No files match.</p>
        )}
      </div>
    </Modal>
  );
}
