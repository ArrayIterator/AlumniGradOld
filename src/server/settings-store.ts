/**
 * Reads and writes superadmin settings and module flags. Values are cached in-process and the
 * cache is replaced on every write, so changes apply to the next request without a restart.
 */
import {
  DEFAULT_MODULES,
  DEFAULT_SETTINGS,
  isModuleKey,
  type ModuleKey,
  SETTING_NAMES,
  type Settings,
  settingKey,
} from "../shared/settings";
import { type Db, toDbTime } from "./db";

const NAME_BY_KEY = new Map(SETTING_NAMES.map((name) => [settingKey(name), name]));

/** Cached accessor for settings and modules. */
export class SettingsStore {
  #settings: Settings | null = null;
  #modules: Record<ModuleKey, boolean> | null = null;

  constructor(private readonly db: Db) {}

  /** Returns effective settings (stored values over defaults). */
  async get(): Promise<Settings> {
    if (this.#settings) {
      return this.#settings;
    }
    const rows: { setting_key: string; setting_value: string }[] = await this.db
      .sql`SELECT setting_key, setting_value FROM settings`;
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      const name = NAME_BY_KEY.get(row.setting_key);
      if (name) {
        merged[name] = JSON.parse(row.setting_value);
      }
    }
    this.#settings = merged as unknown as Settings;
    return this.#settings;
  }

  /**
   * Persists an already-validated patch.
   * @param actorId - user recorded in `settings.updated_by`.
   * @returns the settings after the update.
   */
  async update(patch: Partial<Settings>, actorId: string | null): Promise<Settings> {
    const now = toDbTime(new Date());
    await this.db.sql.begin(async (tx) => {
      for (const [name, value] of Object.entries(patch)) {
        const key = settingKey(name as keyof Settings);
        const json = JSON.stringify(value);
        const updated =
          await tx`UPDATE settings SET setting_value = ${json}, updated_by = ${actorId}, updated_at = ${now} WHERE setting_key = ${key}`;
        if (updated.count === 0) {
          await tx`INSERT INTO settings (setting_key, setting_value, updated_by, updated_at) VALUES (${key}, ${json}, ${actorId}, ${now})`;
        }
      }
    });
    this.#settings = null;
    return this.get();
  }

  /** Returns every module's enabled flag. */
  async modules(): Promise<Record<ModuleKey, boolean>> {
    if (this.#modules) {
      return this.#modules;
    }
    const rows: { module_key: string; is_enabled: number }[] = await this.db
      .sql`SELECT module_key, is_enabled FROM modules`;
    const result = { ...DEFAULT_MODULES };
    for (const row of rows) {
      if (isModuleKey(row.module_key)) {
        result[row.module_key] = Number(row.is_enabled) === 1;
      }
    }
    this.#modules = result;
    return result;
  }

  /** Enables or disables a module. */
  async setModule(key: ModuleKey, enabled: boolean): Promise<void> {
    const flag = enabled ? 1 : 0;
    const now = toDbTime(new Date());
    const updated = await this.db
      .sql`UPDATE modules SET is_enabled = ${flag}, updated_at = ${now} WHERE module_key = ${key}`;
    if (updated.count === 0) {
      await this.db
        .sql`INSERT INTO modules (module_key, is_enabled, updated_at) VALUES (${key}, ${flag}, ${now})`;
    }
    this.#modules = null;
  }
}
