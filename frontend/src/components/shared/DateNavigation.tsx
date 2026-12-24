import Button from './Button';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import DateInput from './DateInput';

export default function DateNavigation({ value, type = 'date', label, current, onChange, onPrevious, onNext,
 previousLabel = '上一天', nextLabel = '下一天', previousDisabled = false, nextDisabled = false, min, max }: {
 value: string; type?: 'date' | 'month'; label: string; current: string;
 onChange: (value: string) => void; onPrevious: () => void; onNext: () => void;
 previousLabel?: string; nextLabel?: string; previousDisabled?: boolean; nextDisabled?: boolean; min?: string; max?: string;
}) {
 return <div className="date-navigation compact-date-navigation">
  <Button type="button" className="date-today" onClick={() => onChange(current)}>{type === 'month' ? '本月' : '今天'}</Button>
  <button type="button" className="date-step" aria-label={previousLabel} title={previousLabel} disabled={previousDisabled} onClick={onPrevious}><ChevronLeft size={20}/></button>
  <button type="button" className="date-step" aria-label={nextLabel} title={nextLabel} disabled={nextDisabled} onClick={onNext}><ChevronRight size={20}/></button>
  <label className="date-label"><span className="sr-only">{label}</span><DateInput type={type} value={value} min={min} max={max} onChange={event => { if (event.target.value) onChange(event.target.value); }}/></label>
 </div>;
}
