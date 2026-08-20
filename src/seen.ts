import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** $DSH_HOME/profiles/default/data/gap-feed/seen.json（与 reminders.json 同目录） */
export function defaultSeenPath(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(home, 'profiles', 'default', 'data', 'gap-feed', 'seen.json');
}

function loadSeenKeys(filePath: string): string[] {
  try {
    const data: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (Array.isArray(data)) return data.filter((k): k is string => typeof k === 'string');
  } catch {
    /* 缺失/损坏：视为空，不影响启动 */
  }
  return [];
}

function saveSeenKeys(filePath: string, keys: string[]): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(keys, null, 2));
  } catch {
    /* 写失败仅丢去重持久化，内存态仍生效 */
  }
}

/** 已推送内容 id 集合：内存 Set 为真源，变更即落盘（进程重启不重复推） */
export class SeenStore {
  private readonly keys: Set<string>;

  constructor(initial: string[] = [], private readonly persist: (keys: string[]) => void = () => {}) {
    this.keys = new Set(initial);
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  list(): string[] {
    return Array.from(this.keys);
  }

  add(key: string): void {
    if (this.keys.has(key)) return;
    this.keys.add(key);
    this.persist(Array.from(this.keys));
  }
}

/** 组装：读文件 → 内存态，每次 add 写回（文件缺失/损坏静默降级为空） */
export function createSeenStore(options: { filePath?: string } = {}): SeenStore {
  const filePath = options.filePath ?? defaultSeenPath();
  return new SeenStore(loadSeenKeys(filePath), (keys) => saveSeenKeys(filePath, keys));
}
