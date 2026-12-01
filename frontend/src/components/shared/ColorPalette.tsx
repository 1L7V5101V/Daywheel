import { activityColorNames, activityPalette } from '../../lib/palette';
import type { CSSProperties } from 'react';

export default function ColorPalette({ value, onChange }: { value: string | null; onChange: (color: string) => void }) {
 const colors: readonly string[] = value && !activityPalette.some(color => color.toLowerCase() === value.toLowerCase()) ? [...activityPalette, value] : activityPalette;
 return <div className="color-palette" role="group" aria-label="活动颜色">{colors.map((color, index) => <button
  type="button" key={color} className="color-swatch" style={{ '--swatch-color': color } as CSSProperties}
  title={`${activityColorNames[index] ?? '当前颜色'} ${color}`} aria-label={`${activityColorNames[index] ?? '当前颜色'} ${color}`}
  aria-pressed={value?.toLowerCase() === color.toLowerCase()} onClick={() => onChange(color)}><span aria-hidden="true"/></button>)}</div>;
}
