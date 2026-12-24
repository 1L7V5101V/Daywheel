import { NavLink, useLocation } from 'react-router-dom';
import MotionNav from '../../components/shared/MotionNav';
export default function JournalHeader() {
 const { pathname } = useLocation();
 return <header className="journal-header"><h1>身体日志</h1><MotionNav segmented selected={pathname} memoryKey="journal" className="journal-views" aria-label="身体日志视图"><NavLink to="/journal" end>今日打卡</NavLink><NavLink to="/journal/stats">统计</NavLink></MotionNav></header>;
}
