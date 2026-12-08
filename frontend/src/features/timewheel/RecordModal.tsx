import { useDialogClose } from '../../components/shared/motion';
import Dialog from '../../components/shared/Dialog';
import Select from '../../components/shared/Select';
import DateInput from '../../components/shared/DateInput';
import { useEffect, useRef, useState } from 'react';
import type { ActivityRecord, Categories, RecordInput } from '../../api/timewheel';
import { timewheelApi } from '../../api/timewheel';
import { localInput, toWholeSecondIso } from '../../lib/timewheel';
export default function RecordModal({ record, start, end, categories, onClose: closeImmediately, onSaved }: {
    record?: ActivityRecord;
    start: number;
    end: number;
    categories: Categories;
    onClose: () => void;
    onSaved: () => Promise<void>;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const onClose = useDialogClose(ref, closeImmediately);
    const [selection, setSelection] = useState(record?.is_unrecorded ? '' : record?.activity_type_id ?? '');
    const [from, setFrom] = useState(localInput(start));
    const [to, setTo] = useState(localInput(end));
    const [note, setNote] = useState(record?.note ?? '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [deleting, setDeleting] = useState(false);
    useEffect(() => { ref.current?.showModal(); }, []);
    async function save(remove = false) { if (busy)
        return; setBusy(true); setError(''); try {
        if (remove && record)
            await timewheelApi.deleteRecord(record.id);
        else {
            const body: RecordInput = { activity_type_id: selection || null, is_unrecorded: !selection, start_at: toWholeSecondIso(from), end_at: toWholeSecondIso(to), note };
            if (Date.parse(body.start_at) >= Date.parse(body.end_at) || Date.parse(body.end_at) > Date.now())
                throw new Error('未保存：起止时间无效，结束时间不能晚于当前时刻。');
            if (record)
                await timewheelApi.patchRecord(record.id, body);
            else
                await timewheelApi.createRecord(body);
        }
        await onSaved();
        onClose();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : '未保存：请求失败');
    }
    finally {
        setBusy(false);
    } }
    return <Dialog onDismiss={onClose} dismissDisabled={busy} ref={ref} aria-labelledby="record-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}><h2 id="record-title">{deleting ? '删除这条记录？' : record ? '编辑记录' : '在空缺内新增记录'}</h2>{deleting ? <><p className="font-mono-time">{localInput(record!.start_at).replace('T', ' ')} 至 {localInput(record!.end_at).replace('T', ' ')}</p><p>仅删除此记录，活动类型和其他历史记录保留。</p><div className="actions"><button disabled={busy} className="danger" onClick={() => void save(true)}>确认删除</button><button disabled={busy} onClick={() => setDeleting(false)}>取消</button></div></> : <form onSubmit={e => { e.preventDefault(); void save(); }}><fieldset disabled={busy}><label>活动<Select value={selection} onChange={e => setSelection(e.target.value)}><option value="">未记录</option>{categories.categories.map(c => <optgroup key={c.id} label={c.name + (c.archived_at ? '（已归档）' : '')}>{c.types.filter(t => !t.archived_at || t.id === record?.activity_type_id).map(t => <option key={t.id} value={t.id}>{t.name}{t.archived_at ? '（已归档）' : ''}</option>)}</optgroup>)}</Select></label><label>开始日期与时间<DateInput required type="datetime-local" step="1" className="font-mono-time" value={from} onChange={e => setFrom(e.target.value)}/></label><label>结束日期与时间<DateInput required type="datetime-local" step="1" className="font-mono-time" value={to} onChange={e => setTo(e.target.value)}/></label><label>备注（可选）<textarea value={note} onChange={e => setNote(e.target.value)} rows={3}/></label><div className="actions"><button type="submit" className="primary">{busy ? '正在保存…' : '保存'}</button><button type="button" onClick={onClose}>取消</button>{record && <button type="button" className="danger" onClick={() => setDeleting(true)}>删除记录</button>}</div></fieldset></form>}{error && <p role="alert" className="feedback error">{error}</p>}</Dialog>;
}
