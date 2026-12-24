import Button from '../../components/shared/Button';
import ExportGlowBand from '../../components/shared/ExportGlowBand';
import Select from '../../components/shared/Select';
import DateInput from '../../components/shared/DateInput';
import { useState } from 'react';
import { dataApi, downloadExport, type DataFormat, type DataModule, type ExportFormat, type ImportPreview, type ImportSummary } from '../../api/data';
import { queryClient } from '../../api/client';
import { useAction } from '../../components/shared/Feedback';

const modules: Record<DataModule, string> = { timewheel: '时间轮', todo: '待办', journal: '身体日志' };
const counts: Record<keyof ImportSummary, string> = { categories: '分类', types: '活动', records: '记录', todos: '待办', journal_items: '日志项', journal_entries: '日志记录' };
const kinds = { activity_record: '实际记录', todo_item: '待办', journal_entry: '日志记录' };
const reasons: Record<string, string> = { invalid_interval: '时间区间无效', future_time: '结束时间晚于当前时刻', overlap: '时间区间重叠', invalid_title: '待办标题无效', duplicate_title: '未完成待办同名', invalid_count: '次数无效', future_date: '日志日期晚于今天', duplicate_entry: '日志项与日期重复' };
function ModuleSelect({ value, onChange }: { value: DataModule; onChange: (value: DataModule) => void }) {
 return <label>模块<Select value={value} onChange={e => onChange(e.target.value as DataModule)}>{Object.entries(modules).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></label>;
}
export default function DataExchangePanel() {
 const action = useAction();
 const [from, setFrom] = useState(''); const [to, setTo] = useState('');
 const [exportModule, setExportModule] = useState<DataModule>('timewheel');
 const [format, setFormat] = useState<DataFormat>('json'); const [module, setModule] = useState<DataModule>('timewheel');
 const [file, setFile] = useState<File | null>(null); const [preview, setPreview] = useState<ImportPreview | null>(null);
 const [result, setResult] = useState('');
 function resetPreview() { setPreview(null); setResult(''); }
 async function exportData(kind: ExportFormat) {
  if (from && to && from > to) throw new Error('开始日期不能晚于结束日期。');
  await downloadExport(kind, { from, to }, exportModule);
 }
 return <section id="settings-data" className="settings-panel" tabIndex={-1}>
  <div className="panel-heading">
   <div className="panel-heading-main"><h2>数据导入导出</h2><p>使用 JSON 交换完整数据，用 CSV 交换单个模块的记录，或用 ICS 导出日历。</p></div>
  </div>
  <div className="panel-body">
   <div className="data-exchange-grid">
    <div className="settings-block data-exchange-card">
     <ExportGlowBand active={action.busy} />
     <fieldset disabled={action.busy} className="data-exchange-fieldset">
      <h3>导出数据</h3>
      <div className="form-grid"><label>开始日期<DateInput type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)}/></label><label>结束日期<DateInput type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)}/></label></div>
      <p className="hint">日期按主时区筛选，包含结束日期；留空导出全部。JSON 不包含密码、会话或 API 令牌。</p>
      <ModuleSelect value={exportModule} onChange={setExportModule}/>
      <div className="actions data-exchange-actions">
       <button type="button" onClick={() => void action.run(() => exportData('json'), 'JSON 下载已开始。')}>下载 JSON</button>
       <button type="button" onClick={() => void action.run(() => exportData('csv'), 'CSV 下载已开始。')}>下载 CSV</button>
       <button type="button" onClick={() => void action.run(() => exportData('ics'), 'ICS 日历下载已开始。')}>下载 ICS 日历</button>
      </div>
     </fieldset>
    </div>
    <form className="settings-block data-exchange-card" onSubmit={e => { e.preventDefault(); resetPreview(); void action.run(async () => {
     if (!file) throw new Error('请先选择本地文件。');
     if (!file.name.toLowerCase().endsWith('.' + format)) throw new Error('文件扩展名与所选格式不一致。');
     if (file.size > 10 * 1024 * 1024) throw new Error('文件不能超过 10 MB。');
     const content = await file.text();
     setPreview(await dataApi.preview(format === 'json' ? { format, content } : { format, module, content }));
    }, '预览完成，请核对后确认导入。'); }}>
     <fieldset disabled={action.busy} className="data-exchange-fieldset">
      <h3>导入数据</h3>
      <label>文件格式<Select value={format} onChange={e => { setFormat(e.target.value as DataFormat); setFile(null); resetPreview(); }}><option value="json">JSON</option><option value="csv">CSV</option></Select></label>
      {format === 'csv' && <ModuleSelect value={module} onChange={value => { setModule(value); resetPreview(); }}/ >}
      <label>本地文件<input key={format} type="file" accept={'.' + format} onChange={e => { setFile(e.target.files?.[0] ?? null); resetPreview(); }}/></label>
      <p className="hint">最大 10 MB。预览不会写入数据，确认后才会导入。CSV 不保证完整还原。</p>
      <div className="actions data-exchange-actions"><button type="submit" disabled={!file}>{action.busy ? '正在处理…' : '预览导入'}</button></div>
     </fieldset>
    </form>
   </div>
   {preview && <section className="settings-block import-preview-block" aria-label="导入预览">
    <div className="settings-block-header"><h3>可导入 {preview.importable_count} 行，冲突 {preview.conflict_count} 行</h3></div>
    {preview.is_empty_instance && preview.format === 'json' && <p className="feedback">空实例完整还原模式：将还原原始分类、排序、归档状态与设置</p>}
    <ul className="import-summary-grid">{Object.entries(counts).map(([key, label]) => <li key={key}><span>{label}</span><strong>{preview.summary[key as keyof ImportSummary]}</strong></li>)}</ul>
    {preview.conflicts.length > 0 && <><h4>冲突明细</h4><ul className="item-list settings-card-list">{preview.conflicts.map((conflict, index) => <li key={index}><div><h3>第 {conflict.row_index} 行 · {kinds[conflict.kind]}</h3><p>{reasons[conflict.reason] ?? conflict.reason}</p><p style={{ overflowWrap: 'anywhere' }}>{conflict.detail}</p></div></li>)}</ul></>}
    <p className="hint">预览有效期为 15 分钟。确认时会重新检查冲突，以实际导入结果为准。</p>
    <div className="actions"><Button type="button" className="primary" disabled={action.busy} onClick={() => void action.run(async () => {
     // A consumed token must never be submitted again, even if refreshing queries fails.
     const token = preview.preview_token;
     setPreview(null);
     const imported = await dataApi.confirm(token);
     setResult(`已导入 ${imported.imported_count} 行，跳过 ${imported.skipped_conflict_count} 行。`);
     await Promise.all(['timewheel', 'todos', 'journal', 'settings'].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
    }, '导入完成。')}>{preview.is_empty_instance ? '确认导入' : '只导入无冲突部分'}</Button><button type="button" disabled={action.busy} onClick={resetPreview}>取消</button></div>
   </section>}
   {result && <p role="status" className="feedback">{result}</p>}
   {action.feedback}
  </div>
 </section>;
}
