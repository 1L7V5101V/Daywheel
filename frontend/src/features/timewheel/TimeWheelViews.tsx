import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import MotionNav from '../../components/shared/MotionNav';
export default function TimeWheelViews() {
 const { pathname } = useLocation();
 return <MotionNav flat segmented selected={pathname} memoryKey="timewheel" className="timewheel-views" aria-label="时间轮视图"><NavLink to="/timewheel" end>日界面</NavLink><NavLink to="/timewheel/history">历史统计</NavLink></MotionNav>;
}

export function TimeWheelHeader({ description, controls }: { description: string; controls?: ReactNode }) {
    return <header className="timewheel-heading" aria-label={description}>
        <div className="timewheel-title-group"><h1>时间轮</h1><TimeWheelViews/></div>
        {controls && <div className="timewheel-header-controls">{controls}</div>}
    </header>;
}
