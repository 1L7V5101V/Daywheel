import { ExternalLink } from 'lucide-react';
import type { JournalEntry, JournalItem } from '../api/journal';
import type { CSSProperties } from 'react';

export default function DesktopJournalWidget({ items, entries, date, busy, onIncrement, onClear, onOpen }: {
 items: JournalItem[]; entries: JournalEntry[]; date: string; busy: boolean;
 onIncrement: (item: JournalItem) => void; onClear: (item: JournalItem) => void; onOpen: () => void;
}) {
 const active = items.filter(item => !item.archived_at).sort((a, b) => a.display_order - b.display_order);
 return <section className="desktop-list-panel" aria-label="今日日志">
  <p className="desktop-hint">{date} · 点击项目 +1，点圆圈清空</p>
  <div className="desktop-list-scroll"><ul className="desktop-journal">{active.map(item => {
   const count = entries.find(entry => entry.item_id === item.id && entry.entry_date === date)?.count ?? 0;
   return <li key={item.id} style={{ '--activity-color': item.color } as CSSProperties}>
    <button className="desktop-journal-increment" disabled={busy || count >= 99} aria-label={item.name + ' +1'} onClick={() => onIncrement(item)}><span aria-hidden="true">{item.icon}</span><span>{item.name}</span><small>+1</small></button>
    <button className={'desktop-journal-count font-mono-time' + (count ? ' has-count' : '')} disabled={busy || !count} aria-label={'清空' + item.name} title="清空今日次数" onClick={() => onClear(item)}><span key={count}>{count}</span></button>
   </li>;
  })}</ul>{!active.length && <p className="desktop-empty">在 Web 端添加第一个日志项</p>}</div>
  <button className="desktop-web-link" onClick={onOpen}>在 Web 端查看统计<ExternalLink size={13}/></button>
 </section>;
}
