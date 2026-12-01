export const moduleNames = ["ai-mcp", "forum", "events", "certificates"] as const;
export type ModuleName = (typeof moduleNames)[number];
export type Modules = Record<ModuleName, boolean>;

export interface PageData {
  title: string;
  description: string;
  path: string;
  body: string;
  modules: Modules;
}

export interface Envelope {
  state: string;
  cmd: string;
  type: string;
  payload: unknown;
}
