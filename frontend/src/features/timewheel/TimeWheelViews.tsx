import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
export default function TimeWheelViews() {
 return <nav className="timewheel-views" aria-label="时间轮视图"><NavLink to="/timewheel" end>日界面</NavLink><NavLink to="/timewheel/history">历史统计</NavLink></nav>;
}

export function TimeWheelHeader({ description, controls }: { description: string; controls?: ReactNode }) {
    return <header className="timewheel-heading" aria-label={description}>
        <div className="timewheel-title-group"><h1>时间轮</h1><TimeWheelViews/></div>
        {controls && <div className="timewheel-header-controls">{controls}</div>}
    </header>;
}
