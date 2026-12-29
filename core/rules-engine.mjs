/**
 * D&D 2024 查书核心引擎（单一事实源，供 Antigravity MCP 与 DSH 插件共同调用）。
 * 零外部依赖，直接桥接内置 v3-hybrid.mjs 与 SQLite（mtime 热重载，只读模式）。
 * 注意：绝不向 stdout 写入任何调试信息，以免破坏 MCP stdio 协议帧。
 */
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureDataFile } from './ensure-data.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');
/** 所有路径都相对插件根目录（相对路径）。可用环境变量覆盖。 */
export const DEFAULT_V3_MODULE = process.env.DND_V3_MODULE || join(HERE, 'v3-hybrid.mjs');
export const DEFAULT_DB_PATH = process.env.DND_V3_SQLITE || join(PLUGIN_ROOT, 'data', 'rules.sqlite');
// GitHub 仓库里 rules.sqlite 以 .gz 存放；首次 getDb 时自动解压（见 ensure-data.mjs）。

export const CR_XP_MAP = new Map([
  [0, 10], [0.125, 25], [0.25, 50], [0.5, 100],
  [1, 200], [2, 450], [3, 700], [4, 1100], [5, 1800],
  [6, 2300], [7, 2900], [8, 3900], [9, 5000], [10, 5900],
  [11, 7200], [12, 8400], [13, 10000], [14, 11500], [15, 13000],
  [16, 15000], [17, 18000], [18, 20000], [19, 22000], [20, 25000],
  [21, 33000], [22, 41000], [23, 50000], [24, 62000], [25, 75000],
  [26, 90000], [27, 105000], [28, 120000], [29, 135000], [30, 155000],
]);

const HABITAT_ALIASES = new Map([
  ['极地', '寒带'], ['冰原', '寒带'], ['冻土', '寒带'], ['arctic', '寒带'],
  ['寒带', '寒带'],
  ['海岸', '海岸'], ['coastal', '海岸'], ['海滩', '海岸'],
  ['沙漠', '荒漠'], ['荒漠', '荒漠'], ['desert', '荒漠'],
  ['森林', '森林'], ['树林', '森林'], ['forest', '森林'],
  ['草原', '草原'], ['平原', '草原'], ['grassland', '草原'],
  ['丘陵', '丘陵'], ['hill', '丘陵'], ['hills', '丘陵'],
  ['山地', '山地'], ['山脉', '山地'], ['mountain', '山地'],
  ['沼泽', '沼泽'], ['泥沼', '沼泽'], ['湿地', '沼泽'], ['swamp', '沼泽'],
  ['幽暗地域', '幽暗地域'], ['地底', '幽暗地域'], ['underdark', '幽暗地域'],
  ['水下', '水下'], ['深海', '水下'], ['海洋', '水下'], ['underwater', '水下'],
  ['城市', '城市'], ['城镇', '城市'], ['都市', '城市'], ['urban', '城市'],
  ['任意', '任意栖息地'], ['通用', '任意栖息地'], ['any', '任意栖息地'],
]);

let v3ModPromise = null;
async function getV3Module() {
  if (!v3ModPromise) {
    const url = pathToFileURL(DEFAULT_V3_MODULE).href;
    v3ModPromise = import(url);
  }
  return v3ModPromise;
}

const dbState = { path: '', mtimeMs: 0, db: null, habitatIndex: new Map() };

function closeDbState() {
  if (dbState.db) {
    try { dbState.db.close(); } catch { /* ignore */ }
  }
  dbState.db = null;
  dbState.path = '';
  dbState.mtimeMs = 0;
  dbState.habitatIndex.clear();
}

export function resetRulesEngineCache() {
  closeDbState();
}

function getDb(overridePath) {
  const dbPath = overridePath || DEFAULT_DB_PATH;
  ensureDataFile(dbPath);
  if (!existsSync(dbPath)) {
    closeDbState();
    throw new Error(`找不到规则库 SQLite: ${dbPath}`);
  }
  const mtimeMs = statSync(dbPath).mtimeMs;
  if (dbState.db && dbState.path === dbPath && dbState.mtimeMs === mtimeMs) {
    return dbState;
  }
  closeDbState();
  dbState.db = new DatabaseSync(dbPath, { readOnly: true });
  dbState.path = dbPath;
  dbState.mtimeMs = mtimeMs;
  return dbState;
}

export function formatCr(cr) {
  if (cr === null || cr === undefined || Number.isNaN(Number(cr))) return '?';
  const n = Number(cr);
  if (n === 0.125) return '1/8';
  if (n === 0.25) return '1/4';
  if (n === 0.5) return '1/2';
  return String(n);
}

export function parseCrValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw).trim();
  if (s === '1/8') return 0.125;
  if (s === '1/4') return 0.25;
  if (s === '1/2') return 0.5;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseJsonSafe(raw) {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

export function xpOfMonsterRow(row, fields) {
  const rawXp = fields?.XP ?? fields?.xp ?? '';
  if (rawXp !== '') {
    const n = Number(String(rawXp).replace(/,/g, '').match(/\d+/)?.[0] ?? '');
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const cr = parseCrValue(row.cr ?? fields?.CR);
  if (cr !== null && CR_XP_MAP.has(cr)) return CR_XP_MAP.get(cr);
  return null;
}

/**
 * 解析《怪物图鉴2025》附录 B 各栖息地总表里的怪物中文名列表（带内存缓存）。
 */
function getAppendixBNames(state, canonHabitat) {
  if (state.habitatIndex.has(canonHabitat)) {
    return state.habitatIndex.get(canonHabitat);
  }
  const rows = state.db.prepare(
    `SELECT title_cn, body FROM entries
     WHERE searchable = 1 AND is_banned = 0
       AND id LIKE '01_核心规则2024/怪物图鉴2025/附录B/%'
       AND title_cn LIKE ?`,
  ).all(`%${canonHabitat}%`);

  const cnNames = new Set();
  const enNames = new Set();
  for (const row of rows) {
    const lines = String(row.body || '').split(/\r?\n/);
    for (const line of lines) {
      const m = /^\s*(?:0|1\/8|1\/4|1\/2|\d+)\s+(.+)$/.exec(line.trim());
      if (!m) continue;
      // 每一行形如：3　绿鬼婆Green Hag，木乃伊Mummy，尸妖Wight
      const items = m[1].split(/[，,]+/).map((s) => s.trim()).filter(Boolean);
      for (const item of items) {
        // 提取前导中文名与尾随英文名
        const split = /^([\u4e00-\u9fff·\-—（）()0-9\s]+?)\s*([A-Za-z][A-Za-z0-9'\-\s/]*)$/.exec(item);
        if (split) {
          const cn = split[1].trim();
          const en = split[2].trim().toLowerCase();
          if (cn) cnNames.add(cn);
          if (en) enNames.add(en);
        } else {
          cnNames.add(item);
        }
      }
    }
  }
  const res = { cnNames, enNames };
  state.habitatIndex.set(canonHabitat, res);
  return res;
}

export function normalizeHabitat(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return HABITAT_ALIASES.get(s.toLowerCase()) || HABITAT_ALIASES.get(s) || s;
}

/**
 * 1) 三轨混合检索（直连内置 v3 引擎）。
 */
export async function dndSearch(args = {}) {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('query 不能为空');
  const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
  const rawFullTop = args.fullTop === undefined || args.fullTop === null || args.fullTop === '' ? 3 : Number(args.fullTop);
  const fullTop = Math.max(0, Math.min(5, Number.isFinite(rawFullTop) ? rawFullTop : 3));
  const kindFilter = String(args.kind || '').trim();
  const bookFilter = String(args.book || '').trim();

  const v3 = await getV3Module();
  const res = await v3.hybridSearchV3(query, {
    limit: Math.max(limit * 2, 16),
    dbPath: args.dbPath || DEFAULT_DB_PATH,
    allowBanned: false,
  });
  if (!res) throw new Error(`v3 引擎返回空结果，请检查 SQLite: ${DEFAULT_DB_PATH}`);

  let hits = res.hits || [];
  if (kindFilter) hits = hits.filter((h) => h.kind === kindFilter);
  if (bookFilter) hits = hits.filter((h) => String(h.book || '').includes(bookFilter));
  hits = hits.slice(0, limit);

  const lines = [
    `🔍 检索：「${query}」 | 模式=${res.mode || 'hybrid'} | 命中=${hits.length} 条${res.total !== undefined ? `（库总计=${res.total}）` : ''}`,
    '',
  ];
  if (hits.length === 0) {
    lines.push('未命中任何条目，建议缩短关键词或改用 dnd_filter 结构化筛选。');
    return lines.join('\n');
  }

  hits.forEach((h, idx) => {
    const title = h.titleEn ? `${h.titleCn} (${h.titleEn})` : h.titleCn;
    const head = `${idx + 1}. 【${h.kind || '条目'}】${title} | 《${h.book || '未知'}》${h.page ? ` p.${h.page}` : ''} | id=\`${h.id}\``;
    lines.push(head);
    const fields = h.fields && typeof h.fields === 'object' ? Object.entries(h.fields)
      .filter(([, v]) => v !== '' && v !== null && v !== undefined && typeof v !== 'object')
      .slice(0, 8)
      .map(([k, v]) => `${k}:${v}`) : [];
    if (fields.length) lines.push(`   字段: ${fields.join(' · ')}`);
    const body = String(h.body || '').trim();
    if (idx < fullTop) {
      lines.push(body.length > 1600 ? `${body.slice(0, 1600)}…（完整原文请调 dnd_get_entry id="${h.id}"）` : body);
    } else if (args.includeSnippets !== false) {
      const compact = body.replace(/\s+/g, ' ').slice(0, 180);
      lines.push(`   摘要: ${compact}${body.length > 180 ? '…' : ''}`);
    }
    lines.push('');
  });
  return lines.join('\n').trim();
}

/**
 * 2) SQLite 结构化筛选（含官方附录 B 栖息地解析 + 2024 核心优先）。
 */
export async function dndFilter(args = {}) {
  const state = getDb(args.dbPath);
  const kind = String(args.kind || '').trim();
  const max = Math.max(1, Math.min(100, Number(args.max) || 30));

  // 若没有任何扩展过滤条件且传了 tagParent，可直接复用 sqlFilterV3
  const hasExtendedFilters = Boolean(
    args.habitat || args.creatureType || args.size || args.cr
    || (args.spellLevel !== undefined && args.spellLevel !== null && args.spellLevel !== '')
    || args.spellSchool || args.spellClass || args.spellSave
    || args.itemRarity || args.itemAttune || args.itemCategory
    || args.book || args.bodyContains,
  );
  if (args.tagParent && !hasExtendedFilters) {
    const v3 = await getV3Module();
    const out = v3.sqlFilterV3({
      kind,
      crMin: args.crMin,
      crMax: args.crMax,
      field: args.field,
      value: args.value,
      all: args.all,
      tag: { parent: args.tagParent, child: args.tagChild },
      max,
    }, { dbPath: state.path });
    if (out) return out;
  }

  if (!kind) {
    return '请指定条目类型 kind，例如：怪物 / 法术 / 魔法物品 / 职业 / 子职 / 专长 / 规则 / 冒险创作。';
  }

  const where = ['searchable = 1', 'is_banned = 0', 'kind = ?'];
  const params = [kind];

  if (args.tagParent) {
    const tagParent = String(args.tagParent).trim();
    const tagChild = String(args.tagChild ?? '').trim();
    if (tagChild) {
      where.push('EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = entries.id AND t.parent = ? AND t.child = ?)');
      params.push(tagParent, tagChild);
    } else {
      where.push('EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = entries.id AND t.parent = ?)');
      params.push(tagParent);
    }
  }

  const crExact = parseCrValue(args.cr);
  if (crExact !== null) {
    where.push('cr = ?');
    params.push(crExact);
  }
  if (args.crMin !== undefined && args.crMin !== null && args.crMin !== '') {
    const crMinVal = parseCrValue(args.crMin);
    if (crMinVal === null) throw new Error(`crMin 参数无效: ${args.crMin}`);
    where.push('cr IS NOT NULL AND cr >= ?');
    params.push(crMinVal);
  }
  if (args.crMax !== undefined && args.crMax !== null && args.crMax !== '') {
    const crMaxVal = parseCrValue(args.crMax);
    if (crMaxVal === null) throw new Error(`crMax 参数无效: ${args.crMax}`);
    where.push('cr IS NOT NULL AND cr <= ?');
    params.push(crMaxVal);
  }
  if (args.creatureType) {
    where.push('creature_type LIKE ?');
    params.push(`%${String(args.creatureType).trim()}%`);
  }
  if (args.size) {
    where.push('size LIKE ?');
    params.push(`%${String(args.size).trim()}%`);
  }
  if (args.spellLevel !== undefined && args.spellLevel !== null && args.spellLevel !== '') {
    where.push('spell_level = ?');
    params.push(String(args.spellLevel).trim());
  }
  if (args.spellSchool) {
    where.push('spell_school LIKE ?');
    params.push(`%${String(args.spellSchool).trim()}%`);
  }
  if (args.spellClass) {
    where.push('spell_classes LIKE ?');
    params.push(`%${String(args.spellClass).trim()}%`);
  }
  if (args.spellSave) {
    where.push('spell_save = ?');
    params.push(String(args.spellSave).trim());
  }
  if (args.itemRarity) {
    where.push('item_rarity = ?');
    params.push(String(args.itemRarity).trim());
  }
  if (args.itemAttune) {
    where.push('item_attune = ?');
    params.push(String(args.itemAttune).trim());
  }
  if (args.itemCategory) {
    where.push('item_category LIKE ?');
    params.push(`%${String(args.itemCategory).trim()}%`);
  }
  if (args.book) {
    where.push('book LIKE ?');
    params.push(`%${String(args.book).trim()}%`);
  }
  if (args.bodyContains) {
    where.push('(body LIKE ? OR title_cn LIKE ? OR title_en LIKE ?)');
    const kw = `%${String(args.bodyContains).trim()}%`;
    params.push(kw, kw, kw);
  }

  const rawHabitat = String(args.habitat || '').trim();
  const canonHabitat = normalizeHabitat(rawHabitat);
  const sql = `
    SELECT id, title_cn, title_en, kind, book, is_core, page, cr, creature_type, size,
           ac, hp, spell_level, spell_school, spell_classes, spell_save,
           item_rarity, item_attune, item_category, fields_json, body
    FROM entries
    WHERE ${where.join(' AND ')}
    ORDER BY is_core DESC, COALESCE(cr, 999) ASC, title_cn ASC
    ${canonHabitat ? '' : 'LIMIT 600'}
  `;
  let rows = state.db.prepare(sql).all(...params);

  // 栖息地强过滤（融合《怪物图鉴2025》附录 B 官方名单 + 正文/字段栖息地标签）
  if (canonHabitat) {
    const appendix = getAppendixBNames(state, canonHabitat);
    rows = rows.filter((r) => {
      const cn = String(r.title_cn || '').trim();
      const en = String(r.title_en || '').trim().toLowerCase();
      if (appendix.cnNames.has(cn) || (en && appendix.enNames.has(en))) return true;
      const fields = parseJsonSafe(r.fields_json);
      const habField = String(fields['栖息地'] || '');
      if (habField.includes(canonHabitat) || (rawHabitat && habField.includes(rawHabitat))) return true;
      const body = String(r.body || '');
      return /栖息地[：:]\s*[^\n]{0,120}/.test(body) && (body.includes(canonHabitat) || (rawHabitat && body.includes(rawHabitat)));
    });
  }

  const capped = !canonHabitat && rows.length >= 600;
  const total = rows.length;
  const shown = rows.slice(0, max);
  const lines = [
    `📋 筛选：kind=${kind}${canonHabitat ? ` · 栖息地=${canonHabitat}` : ''}${args.crMin !== undefined || args.crMax !== undefined ? ` · CR=${args.crMin ?? '*'}~${args.crMax ?? '*'}` : ''} | ${capped ? `已扫描到 ${total} 条（达到 600 条扫描上限，可能还有更多）` : `命中=${total} 条`}${total > max ? `（展示前 ${max} 条）` : ''}`,
    '',
  ];
  if (shown.length === 0) {
    lines.push('未命中匹配条目，可放宽 CR 范围或改用 dnd_search 模糊检索。');
    return lines.join('\n');
  }

  for (const r of shown) {
    const fields = parseJsonSafe(r.fields_json);
    const title = r.title_en ? `${r.title_cn} (${r.title_en})` : r.title_cn;
    if (kind === '怪物') {
      const xp = xpOfMonsterRow(r, fields);
      const ac = r.ac || fields.AC || '?';
      const hp = r.hp || fields.HP || '?';
      lines.push(`- **${title}** | CR ${formatCr(r.cr)}${xp !== null ? ` (${xp} XP)` : ''} | AC ${ac} | HP ${hp} | ${r.creature_type || ''}${r.is_core ? ' [2024]' : ''} 《${r.book}》 | id=\`${r.id}\``);
    } else if (kind === '法术') {
      lines.push(`- **${title}** | ${r.spell_level || '?'}环 ${r.spell_school || ''} | 豁免:${r.spell_save || '无'} | 职业:${r.spell_classes || '-'} | 《${r.book}》 | id=\`${r.id}\``);
    } else if (kind === '魔法物品') {
      lines.push(`- **${title}** | ${r.item_rarity || '-'} | ${r.item_attune || '-'} | ${r.item_category || ''} | 《${r.book}》 | id=\`${r.id}\``);
    } else {
      lines.push(`- **${title}** | 《${r.book}》${r.page ? ` p.${r.page}` : ''} | id=\`${r.id}\``);
    }
  }
  return lines.join('\n');
}

/**
 * 内部供遭遇构筑器调用的结构化怪物候选池检索。
 */
export function findMonstersForEncounter({ habitat, crMin = 0, crMax = 30, creatureType, book, max = 60, dbPath } = {}) {
  const state = getDb(dbPath);
  const canonHabitat = normalizeHabitat(habitat);
  const crMinVal = parseCrValue(crMin) ?? 0;
  const crMaxVal = parseCrValue(crMax) ?? 30;
  const where = ['searchable = 1', 'is_banned = 0', "kind = '怪物'", 'cr IS NOT NULL', 'cr >= ?', 'cr <= ?'];
  const params = [crMinVal, crMaxVal];
  if (creatureType) {
    where.push('creature_type LIKE ?');
    params.push(`%${String(creatureType).trim()}%`);
  }
  if (book) {
    where.push('book LIKE ?');
    params.push(`%${String(book).trim()}%`);
  }
  let rows = state.db.prepare(
    `SELECT id, title_cn, title_en, book, is_core, cr, creature_type, ac, hp, fields_json, body
     FROM entries
     WHERE ${where.join(' AND ')}
     ORDER BY is_core DESC, cr DESC, title_cn ASC
     ${canonHabitat ? '' : 'LIMIT 600'}`,
  ).all(...params);

  if (canonHabitat) {
    const appendix = getAppendixBNames(state, canonHabitat);
    rows = rows.filter((r) => {
      const cn = String(r.title_cn || '').trim();
      const en = String(r.title_en || '').trim().toLowerCase();
      if (appendix.cnNames.has(cn) || (en && appendix.enNames.has(en))) return true;
      const fields = parseJsonSafe(r.fields_json);
      const habField = String(fields['栖息地'] || '');
      if (habField.includes(canonHabitat)) return true;
      const body = String(r.body || '');
      return /栖息地[：:]\s*[^\n]{0,120}/.test(body) && body.includes(canonHabitat);
    });
  }

  return rows.slice(0, max).map((r) => {
    const fields = parseJsonSafe(r.fields_json);
    const xp = xpOfMonsterRow(r, fields);
    return {
      id: r.id,
      titleCn: r.title_cn,
      titleEn: r.title_en || '',
      book: r.book,
      isCore: Boolean(r.is_core),
      cr: Number(r.cr),
      crLabel: formatCr(r.cr),
      xp: xp ?? 0,
      ac: r.ac || fields.AC || '',
      hp: r.hp || fields.HP || '',
      creatureType: r.creature_type || '',
    };
  }).filter((m) => m.xp > 0);
}

/**
 * 3) 读取完整未截断条目原文。
 */
export async function dndGetEntry(args = {}) {
  const state = getDb(args.dbPath);
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  const book = String(args.book || '').trim();
  if (!id && !title) throw new Error('必须提供 id 或 title');

  let row = null;
  if (id) {
    row = state.db.prepare(
      'SELECT * FROM entries WHERE id = ? AND is_banned = 0',
    ).get(id);
  }
  if (!row && title) {
    const conds = ['searchable = 1', 'is_banned = 0', '(title_cn = ? OR title_en = ?)'];
    const p = [title, title];
    if (book) {
      conds.push('book LIKE ?');
      p.push(`%${book}%`);
    }
    row = state.db.prepare(
      `SELECT * FROM entries WHERE ${conds.join(' AND ')} ORDER BY is_core DESC, id ASC LIMIT 1`,
    ).get(...p);
    if (!row) {
      const likeConds = ['searchable = 1', 'is_banned = 0', '(title_cn LIKE ? OR title_en LIKE ?)'];
      const lp = [`%${title}%`, `%${title}%`];
      if (book) {
        likeConds.push('book LIKE ?');
        lp.push(`%${book}%`);
      }
      row = state.db.prepare(
        `SELECT * FROM entries WHERE ${likeConds.join(' AND ')} ORDER BY is_core DESC, length(title_cn) ASC LIMIT 1`,
      ).get(...lp);
    }
  }

  if (!row) return `未找到条目（id="${id}" title="${title}"）。请先用 dnd_search 获取准确 id。`;

  const fields = parseJsonSafe(row.fields_json);
  const children = parseJsonSafe(row.children_json);
  const lines = [
    `# ${row.title_cn}${row.title_en ? ` (${row.title_en})` : ''}`,
    `> 出处：《${row.book}》${row.page ? ` p.${row.page}` : ''} | 分类：${row.kind} | id=\`${row.id}\``,
  ];
  const fieldPairs = Object.entries(fields)
    .filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  if (fieldPairs.length) lines.push(`> 字段：${fieldPairs.join(' | ')}`);
  lines.push('', String(row.body || '').trim());

  if (Array.isArray(children) && children.length > 0) {
    lines.push('', `---`, `包含子条目 (${children.length})：`);
    for (const c of children.slice(0, 20)) {
      if (typeof c === 'string') lines.push(`- \`${c}\``);
      else if (c && (c.title || c.id)) lines.push(`- ${c.title || ''} (\`${c.id || ''}\`)`);
    }
    if (children.length > 20) lines.push(`… 其余 ${children.length - 20} 条子条目未列出（索引最多展示前 20 条，共 ${children.length} 条）`);
  }
  return lines.join('\n');
}

/**
 * 4) 查看条目分类统计、书目列表与筛选取值。
 */
export async function dndFacets(args = {}) {
  const state = getDb(args.dbPath);
  const kind = String(args.kind || '').trim();
  const kinds = state.db.prepare(
    'SELECT kind, COUNT(*) AS cnt FROM entries WHERE searchable = 1 AND is_banned = 0 GROUP BY kind ORDER BY cnt DESC',
  ).all();

  const lines = [
    '📚 D&D 规则库分布（可用 kind 列表）：',
    kinds.map((k) => `${k.kind}(${k.cnt})`).join(' · '),
  ];

  if (kind) {
    const v3 = await getV3Module();
    const detail = v3.sqlFilterV3({ facets: true, kind }, { dbPath: state.path });
    if (detail) lines.push('', detail);
    const books = state.db.prepare(
      'SELECT book, COUNT(*) AS cnt FROM entries WHERE searchable = 1 AND is_banned = 0 AND kind = ? GROUP BY book ORDER BY cnt DESC LIMIT 20',
    ).all(kind);
    if (books.length) {
      lines.push('', `《${kind}》主要出处书目：${books.map((b) => `${b.book}(${b.cnt})`).join('、')}`);
    }
  } else {
    lines.push('', '支持官方附录 B 栖息地别名：寒带/极地、海岸、荒漠/沙漠、森林、草原、丘陵、山地、沼泽、幽暗地域、水下、城市、任意栖息地。');
  }
  return lines.join('\n');
}
