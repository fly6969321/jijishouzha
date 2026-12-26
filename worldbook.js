// Native World Info boundary. All other summary code works on the same entry shape as the script edition.
import { createWorldInfoEntry, selected_world_info, METADATA_KEY, world_info_position, worldInfoCache } from '../../../world-info.js';

export function boundWorldbook(context) {
    const character = context.characters?.[context.characterId];
    const choices = [
        [context.groupId ? null : character?.data?.extensions?.world, '角色主世界书'],
        [context.chatMetadata?.[METADATA_KEY], '聊天世界书'],
        [selected_world_info?.[0], '全局激活第一本'],
    ];
    return choices.find(([name]) => name) || [null, ''];
}

function checkedBook(data) {
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
        throw new Error('世界书读取失败，本次操作已停止');
    }
    return data;
}

export async function readEntries(context, name) {
    if (context.getWorldInfoNames && !context.getWorldInfoNames().includes(name)) throw new Error("绑定的世界书不存在，请重新绑定");
    const book = checkedBook(await context.loadWorldInfo(name));
    return Object.values(book.entries).map(row => ({
        identifier: String(row.uid),
        uid: row.uid,
        name: row.comment || '',
        comment: row.comment || '',
        content: row.content || '',
        enabled: !row.disable,
        __st: structuredClone(row),
    }));
}

function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

async function readStored(context, name) {
    const response = await fetch('/api/worldinfo/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ name }),
        cache: 'no-store',
    });
    if (!response.ok) throw new Error('世界书回读失败（HTTP ' + response.status + '）');
    return checkedBook(await response.json());
}

async function editableBook(context, name) {
    const stored = await readStored(context, name);
    const local = checkedBook(await context.loadWorldInfo(name));
    if (!equal(local, stored)) throw new Error('世界书正在保存或已在其他窗口修改，请刷新后重试');
    return stored;
}

async function persist(context, name, data) {
    // saveWorldInfo also updates the editor cache. Check disk before reporting a successful write.
    try {
        await context.saveWorldInfo(name, data, true);
        if (!equal(data, await readStored(context, name))) throw new Error('世界书保存校验失败，本次操作已停止');
    } catch (error) {
        if (equal(worldInfoCache.get(name), data)) worldInfoCache.delete(name);
        throw error;
    }
}

function checkOriginal(book, en) {
    if (!en.__st || !equal(book.entries[en.uid], en.__st)) {
        throw new Error('世界书条目已变化，请刷新后重试');
    }
}

function updateEmbeddedEntry(book, row) {
    const list = book.originalData?.entries;
    if (!Array.isArray(list)) return;
    let item = list.find(x => String(x.id ?? x.uid) === String(row.uid));
    if (!item) {
        item = { id: row.uid, keys: row.key, secondary_keys: row.keysecondary, selective: row.selective, constant: row.constant, insertion_order: row.order };
        list.push(item);
    }
    item.comment = row.comment;
    item.content = row.content;
    item.enabled = !row.disable;
    item.position = 'after_char';
    item.extensions = { ...item.extensions, position: row.position };
}

const pending = new Map();
// A failed read-back can follow a successful write. Only resume the exact
// same generated entry and require the complete stored book to match.
const attempted = new WeakMap();

export function updateEntries(context, name, { entries, removed = [], verify = [] }, guard) {
    async function write() {
        const data = await editableBook(context, name);
        await guard();
        const receiptKey = verify[0];
        const prior = receiptKey && attempted.get(receiptKey);
        if (prior?.complete && equal(data, prior.complete)) return true;
        const merged = prior?.merged && equal(data, prior.merged);
        for (const en of removed) checkOriginal(data, en);
        for (const en of merged ? [] : entries) {
            let row;
            if (en.uid != null) {
                checkOriginal(data, en);
                row = data.entries[en.uid];
            } else {
                if (Object.values(data.entries).some(row => row.comment === (en.comment || en.name))) {
                    throw new Error('同名总结已存在，请刷新后重试');
                }
                row = createWorldInfoEntry(name, data);
                if (!row) throw new Error('世界书未能分配新 UID');
                row.key = [...(en.keys || [])];
                row.keysecondary = [...(en.secondary_keys || [])];
                row.constant = en.constant !== false;
                row.selective = !!en.selective;
                row.order = en.insertion_order ?? 100;
                row.addMemo = true;
            }
            row.comment = en.comment || en.name || '';
            row.content = en.content || '';
            row.disable = en.enabled === false;
            row.position = world_info_position.after;
            updateEmbeddedEntry(data, row);
        }
        if (!merged && entries.length) {
            if (receiptKey) attempted.set(receiptKey, {merged:structuredClone(data)});
            await persist(context, name, data);
        }
        if (removed.length) {
            // Legacy migration is deliberately two-phase: keep source entries until the merge is durable.
            const latest = await editableBook(context, name);
            await guard();
            for (const en of verify) {
                const row = en.uid != null ? latest.entries[en.uid] : Object.values(latest.entries).find(x => x.comment === (en.comment || en.name));
                if (!row || row.content !== en.content) throw new Error('合并正文校验失败，已保留旧条目');
            }
            for (const en of removed) {
                checkOriginal(latest, en);
                delete latest.entries[en.uid];
            }
            if (Array.isArray(latest.originalData?.entries)) {
                const deleted = new Set(removed.map(en => String(en.uid)));
                latest.originalData.entries = latest.originalData.entries.filter(en => !deleted.has(String(en.id ?? en.uid)));
            }
            if (receiptKey) attempted.set(receiptKey, {...attempted.get(receiptKey), complete:structuredClone(latest)});
            await persist(context, name, latest);
        }
        if (receiptKey) attempted.delete(receiptKey);
        return true;
    }
    const last = pending.get(name) || Promise.resolve();
    const next = last.catch(() => {}).then(write);
    pending.set(name, next);
    return next.finally(() => { if (pending.get(name) === next) pending.delete(name); });
}
