import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface AtomicWriteIO {
  mkdir: typeof fs.mkdir;
  writeFile: typeof fs.writeFile;
  rename: typeof fs.rename;
  unlink?: typeof fs.unlink;
}

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS = [25, 60, 120];

export async function renameWithRetry(
  io: Pick<AtomicWriteIO, 'rename'>,
  source: string,
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason || new Error('操作已取消');
    try {
      await io.rename(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (!code || !RETRY_CODES.has(code) || attempt >= RETRY_DELAYS.length || signal?.aborted) throw error;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS[attempt]));
    }
  }
}

export async function atomicWriteFile(
  io: AtomicWriteIO,
  target: string,
  data: string | Uint8Array,
  encoding: BufferEncoding = 'utf8',
): Promise<void> {
  await io.mkdir(path.dirname(target), {recursive: true});
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await io.writeFile(temp, data, typeof data === 'string' ? encoding : undefined);
    await renameWithRetry(io, temp, target);
  } catch (error) {
    await (io.unlink || fs.unlink)(temp).catch(() => {});
    throw error;
  }
}
