import { Checkbox } from '../../components/shared/ChoiceControls';
import Button from '../../components/shared/Button';
import { useDialogClose } from '../../components/shared/motion';
import ActionMenu from '../../components/shared/ActionMenu';
import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';
import Dialog from '../../components/shared/Dialog';
import Select from '../../components/shared/Select';
import ColorPalette from '../../components/shared/ColorPalette';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { timewheelApi, type ActivityCategory, type ActivityType, type Categories } from '../../api/timewheel';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
const defaultColor = '#4285F4';
type Edit = {
    kind: 'category';
    item?: ActivityCategory;
} | {
    kind: 'type';
    item?: ActivityType;
    categoryId?: string;
};
function Editor({ edit, data, onClose: closeImmediately, onSaved }: {
    edit: Edit;
    data: Categories;
    onClose: () => void;
    onSaved: () => Promise<void>;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const onClose = useDialogClose(ref, closeImmediately);
    const [name, setName] = useState(edit.item?.name ?? '');
    const [color, setColor] = useState(edit.kind === 'category' ? edit.item?.color ?? defaultColor : defaultColor);
    const [category, setCategory] = useState(edit.kind === 'type' ? edit.item?.category_id ?? edit.categoryId ?? '' : '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => { ref.current?.showModal(); }, []);
    return <Dialog onDismiss={onClose} dismissDisabled={busy} ref={ref} aria-labelledby="classification-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}><h2 id="classification-title">{edit.item ? '编辑' : '新增'}{edit.kind === 'category' ? '大类' : '活动'}</h2><form onSubmit={e => { e.preventDefault(); if (busy)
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
    } })(); }}><fieldset disabled={busy}><label>名称<input autoFocus required maxLength={200} pattern=".*\S.*" value={name} onChange={e => setName(e.target.value)}/></label>{edit.kind === 'category' ? <><p className="color-picker-label">颜色</p><ColorPalette value={color} onChange={setColor}/></> : <label>所属大类<Select required value={category} onChange={e => setCategory(e.target.value)}><option value="" disabled>选择大类</option>{data.categories.filter(c => !c.archived_at || c.id === category).map(c => <option key={c.id} value={c.id} disabled={!!c.archived_at}>{c.name}{c.archived_at ? '（已归档）' : ''}</option>)}</Select></label>}<div className="actions"><Button className="primary" type="submit">{busy ? '正在保存…' : '保存'}</Button><button type="button" onClick={onClose}>取消</button></div></fieldset></form>{error && <p role="alert" className="feedback error">{error}</p>}</Dialog>;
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
    return <section id="settings-activities" className="settings-panel classification-panel" tabIndex={-1}>
      <div className="panel-heading">
        <div className="panel-heading-main">
          <h2>时间轮活动</h2>
          <p>按大类统一管理活动与配色；主界面快捷按钮顺序可在时间轮页直接拖拽调整。</p>
        </div>
        <div className="classification-toolbar">
          <label className="check"><Checkbox checked={archived} onChange={e => setArchived(e.target.checked)}/>显示归档</label>
          <Button disabled={busy} onClick={() => setEdit({ kind: 'category' })}><Plus size={17}/>新增大类</Button>
        </div>
      </div>
      <div className="panel-body">
        {data.error ? <LoadError error={data.error} retry={() => void data.refetch()}/> : !data.data ? <p role="status" className="muted">正在读取活动…</p> : <div className="classification-groups">{data.data.categories.filter(c => archived || !c.archived_at).map(c => <div className="category-group" key={c.id}>
          <div className="category-heading">
            <button className="category-name" disabled={busy} aria-label={'编辑大类 ' + c.name} onClick={() => setEdit({ kind: 'category', item: c })}><i className="activity-dot" style={{ background: c.color }}/><span>{c.name}</span>{c.archived_at && <span className="badge">已归档</span>}</button>
            {!c.archived_at && <button className="category-add" disabled={busy} aria-label={'新增活动到 ' + c.name} title="新增活动" onClick={() => setEdit({ kind: 'type', categoryId: c.id })}><Plus size={18}/></button>}
            <ActionMenu name={c.name + '大类'} disabled={busy} actions={[
              { label: '编辑', icon: <Pencil size={17}/>, run: () => setEdit({ kind: 'category', item: c }) },
              { label: c.archived_at ? '恢复大类' : '归档大类', icon: c.archived_at ? <ArchiveRestore size={17}/> : <Archive size={17}/>, run: () => void run(() => c.archived_at ? timewheelApi.restoreCategory(c.id) : timewheelApi.archiveCategory(c.id)) },
            ]}/>
          </div>
          <ul className="classification-types">{c.types.filter(t => archived || !t.archived_at).map(t => <li key={t.id}>
            <button className="type-name" disabled={busy || !!c.archived_at} aria-label={'编辑活动 ' + t.name} onClick={() => setEdit({ kind: 'type', item: t })}><span>{t.name}</span>{t.archived_at && <span className="badge">已归档</span>}</button>
            <ActionMenu name={t.name} disabled={busy} actions={[
              { label: '编辑', icon: <Pencil size={17}/>, disabled: !!c.archived_at, run: () => setEdit({ kind: 'type', item: t }) },
              { label: t.archived_at ? '恢复' : '归档', icon: t.archived_at ? <ArchiveRestore size={17}/> : <Archive size={17}/>, run: () => void run(() => t.archived_at ? timewheelApi.restoreType(t.id) : timewheelApi.archiveType(t.id)) },
            ]}/>
          </li>)}</ul>
        </div>)}</div>}
        {message && <p role={failed ? 'alert' : 'status'} className={'feedback action-toast' + (failed ? ' error' : '')}>{message}</p>}
        {edit && data.data && <Editor edit={edit} data={data.data} onClose={() => setEdit(null)} onSaved={refresh}/>}
      </div>
    </section>;
}
