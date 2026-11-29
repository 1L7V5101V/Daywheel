import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { timewheelApi, type ActivityCategory, type ActivityType, type Categories } from '../../api/timewheel';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
const colors = ['#A3B8D1', '#9CB7A0', '#B9A6CE', '#D8A5AC', '#D9B58B', '#B6B7BA', '#A6BDB8', '#C3B6A5'];
type Edit = {
    kind: 'category';
    item?: ActivityCategory;
} | {
    kind: 'type';
    item?: ActivityType;
    categoryId?: string;
};
function Editor({ edit, data, onClose, onSaved }: {
    edit: Edit;
    data: Categories;
    onClose: () => void;
    onSaved: () => Promise<void>;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const [name, setName] = useState(edit.item?.name ?? '');
    const [color, setColor] = useState(edit.kind === 'category' ? edit.item?.color ?? colors[0] : colors[0]);
    const [category, setCategory] = useState(edit.kind === 'type' ? edit.item?.category_id ?? edit.categoryId ?? '' : '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => { ref.current?.showModal(); }, []);
    return <dialog ref={ref} aria-labelledby="classification-title" onCancel={e => { if (busy)
        e.preventDefault();
    else
        onClose(); }}><h2 id="classification-title">{edit.item ? '编辑' : '新增'}{edit.kind === 'category' ? '大类' : '活动'}</h2><form onSubmit={e => { e.preventDefault(); if (busy)
        return; setBusy(true); setError(''); void (async () => { try {
        if (edit.kind === 'category') {
            if (edit.item)
                await timewheelApi.patchCategory(edit.item.id, { name, color });
            else
                await timewheelApi.createCategory({ name, color });
        }
        else {
            if (edit.item)
                await timewheelApi.patchType(edit.item.id, { name, category_id: category });
            else
                await timewheelApi.createType({ name, category_id: category, display_order: Math.max(-1, ...data.display_order.map(t => t.display_order)) + 1 });
        }
        await onSaved();
        onClose();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : '未保存：请求失败');
    }
    finally {
        setBusy(false);
    } })(); }}><fieldset disabled={busy}><label>名称<input autoFocus required maxLength={200} pattern=".*\S.*" value={name} onChange={e => setName(e.target.value)}/></label>{edit.kind === 'category' ? <><label>莫兰迪色<select value={color} onChange={e => setColor(e.target.value)}>{[...new Set([...colors, color])].map(c => <option key={c} value={c}>{c}</option>)}</select></label><div className="color-options" role="group" aria-label="大类配色">{colors.map(c => <button type="button" key={c} aria-label={c} aria-pressed={c === color} style={{ background: c }} onClick={() => setColor(c)}/>)}</div></> : <label>所属大类<select required value={category} onChange={e => setCategory(e.target.value)}><option value="" disabled>选择大类</option>{data.categories.filter(c => !c.archived_at || c.id === category).map(c => <option key={c.id} value={c.id} disabled={!!c.archived_at}>{c.name}{c.archived_at ? '（已归档）' : ''}</option>)}</select></label>}<div className="actions"><button className="primary" type="submit">{busy ? '正在保存…' : '保存'}</button><button type="button" onClick={onClose}>取消</button></div></fieldset></form>{error && <p role="alert" className="feedback error">{error}</p>}</dialog>;
}
export default function CategoriesPanel() {
    const data = useQuery({ queryKey: ['timewheel', 'categories'], queryFn: () => timewheelApi.categories(true) });
    const [archived, setArchived] = useState(false);
    const [edit, setEdit] = useState<Edit | null>(null);
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const [message, setMessage] = useState('');
    const [failed, setFailed] = useState(false);
    useEffect(() => { if (!message || failed) return; const timer = setTimeout(() => setMessage(''), 3000); return () => clearTimeout(timer); }, [message, failed]);
    async function refresh() { await queryClient.invalidateQueries({ queryKey: ['timewheel'] }); }
    async function run(fn: () => Promise<unknown>) { if (lock.current)
        return; lock.current = true; setBusy(true); setMessage(''); setFailed(false); try {
        await fn();
        await refresh();
        setMessage('已保存');
    }
    catch (e) {
        setFailed(true);
        setMessage(e instanceof Error ? e.message : '未保存：请求失败');
    }
    finally {
        lock.current = false;
        setBusy(false);
    } }
    return <section className="settings-panel"><div className="panel-heading"><h2>时间轮分类与活动</h2><p>大类统一配色，小类独立排列。归档保留历史记录。</p></div><div className="panel-body"><div className="actions"><button disabled={busy} onClick={() => setEdit({ kind: 'category' })}>新增大类</button><label className="check"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)}/>查看已归档项目</label></div>{data.error ? <LoadError error={data.error} retry={() => void data.refetch()}/> : !data.data ? <p role="status">正在读取分类…</p> : data.data.categories.filter(c => archived || !c.archived_at).map(c => <section className="category-group" key={c.id}><div className="category-heading"><h3><i className="activity-dot" style={{ background: c.color }}/>{c.name}{c.archived_at && <span className="badge">已归档</span>}</h3><div className="actions"><button disabled={busy} onClick={() => setEdit({ kind: 'category', item: c })}>编辑</button><button disabled={busy} onClick={() => void run(() => c.archived_at ? timewheelApi.restoreCategory(c.id) : timewheelApi.archiveCategory(c.id))}>{c.archived_at ? '恢复大类' : '归档大类'}</button>{!c.archived_at && <button disabled={busy} onClick={() => setEdit({ kind: 'type', categoryId: c.id })}>新增活动</button>}</div></div><ul className="item-list">{c.types.filter(t => archived || !t.archived_at).map(t => <li key={t.id}><h3>{t.name}{t.archived_at && <span className="badge">已归档</span>}</h3><div className="actions"><button disabled={busy || !!c.archived_at} onClick={() => setEdit({ kind: 'type', item: t })}>编辑</button><button disabled={busy} onClick={() => void run(() => t.archived_at ? timewheelApi.restoreType(t.id) : timewheelApi.archiveType(t.id))}>{t.archived_at ? '恢复' : '归档'}</button></div></li>)}</ul></section>)}{message && <p role={failed ? 'alert' : 'status'} className={'feedback action-toast' + (failed ? ' error' : '')}>{message}</p>}{edit && data.data && <Editor edit={edit} data={data.data} onClose={() => setEdit(null)} onSaved={refresh}/>}</div></section>;
}
