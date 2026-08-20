import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSeenStore, SeenStore } from '../src/seen';

describe('SeenStore', () => {
  it('add 幂等，has/list 一致', () => {
    const seen = new SeenStore();
    seen.add('a');
    seen.add('a');
    expect(seen.has('a')).toBe(true);
    expect(seen.has('b')).toBe(false);
    expect(seen.list()).toEqual(['a']);
  });

  it('损坏/缺失文件降级为空，不抛错', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gap-feed-seen-'));
    const filePath = join(dir, 'seen.json');
    try {
      const broken = createSeenStore({ filePath: join(dir, 'missing.json') });
      expect(broken.list()).toEqual([]);
      createSeenStore({ filePath }).add('x'); // 写入合法文件
      const corrupted = createSeenStore({ filePath: join(dir, 'bad.json') });
      expect(corrupted.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('持久化：落盘后新实例恢复（模拟 dsh 重启不重复推）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gap-feed-seen-'));
    const filePath = join(dir, 'seen.json');
    try {
      createSeenStore({ filePath }).add('hot-1');
      const reopened = createSeenStore({ filePath });
      expect(reopened.has('hot-1')).toBe(true);
      expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['hot-1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
