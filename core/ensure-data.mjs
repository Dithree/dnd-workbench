/**
 * 首次运行自动准备大文件。
 *
 * GitHub 单文件上限 100 MB，所以仓库里的大规则库以 `data/rules.sqlite.gz`（约 76 MB）形式存放，
 * 而不是 168 MB 的原始 sqlite。第一次查询/自检时这里会自动把它解压成同目录的 `rules.sqlite`
 * （只解压一次；之后直接用）。发布用的 zip 也可以直接带解压好的 `rules.sqlite`。
 *
 * 所有路径都是调用方按「相对插件根目录」算好的，本文件不写死任何绝对路径。
 */
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * 如果 filePath 不存在、但同目录有 filePath + '.gz'，就解压出来。
 * @param {string} filePath
 * @returns {string} filePath
 */
export function ensureDataFile(filePath) {
  try {
    if (existsSync(filePath)) return filePath;
    const gz = filePath + '.gz';
    if (!existsSync(gz)) return filePath;
    process.stderr.write(`[dnd-workbench] 首次运行：解压 ${basename(gz)} → ${basename(filePath)}（只做一次）…\n`);
    const buf = gunzipSync(readFileSync(gz));
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    try {
      renameSync(tmp, filePath);
    } catch (e) {
      try { if (existsSync(filePath)) unlinkSync(tmp); } catch { /* ignore */ }
      if (!existsSync(filePath)) throw e;
    }
    process.stderr.write(`[dnd-workbench] 解压完成：${basename(filePath)}（${buf.length} 字节）\n`);
  } catch (e) {
    // 解压失败不在这里抛：后续 getDb/loadV3 的「找不到规则库」会给出更具体的错误。
    process.stderr.write(`[dnd-workbench] 解压 ${basename(filePath)}.gz 失败：${e && e.message ? e.message : e}\n`);
  }
  return filePath;
}
