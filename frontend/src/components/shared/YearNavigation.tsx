import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export default function YearNavigation({ year, onChange, current = new Date().getFullYear() }: { year: number; onChange: (year: number) => void; current?: number }) {
 const [draft, setDraft] = useState(String(year));
 useEffect(() => setDraft(String(year)), [year]);
 function commit() {
  const next = Number(draft);
  if (/^\d{1,4}$/.test(draft) && next >= 1 && next <= 9999) { setDraft(String(next)); if (next !== year) onChange(next); }
  else setDraft(String(year));
 }
 return <div className="date-navigation compact-date-navigation year-navigation">
  <button type="button" className="date-today" onClick={() => onChange(current)}>今年</button>
  <button type="button" className="date-step" aria-label="上一年" title="上一年" disabled={year <= 1} onClick={() => onChange(year - 1)}><ChevronLeft size={20}/></button>
  <button type="button" className="date-step" aria-label="下一年" title="下一年" disabled={year >= 9999} onClick={() => onChange(year + 1)}><ChevronRight size={20}/></button>
  <label className="year-field"><span className="sr-only">选择年份</span><input type="text" aria-label="选择年份" inputMode="numeric" maxLength={4} value={draft} onFocus={event => event.target.select()} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } else if (event.key === 'Escape') { event.preventDefault(); setDraft(String(year)); } }}/><span aria-hidden="true">年</span></label>
 </div>;
}
