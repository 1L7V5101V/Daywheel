import { NavLink } from 'react-router-dom';
export default function JournalHeader() {
 return <header className="journal-header"><h1>身体日志</h1><nav className="journal-views" aria-label="身体日志视图"><NavLink to="/journal" end>今日打卡</NavLink><NavLink to="/journal/stats">统计</NavLink></nav></header>;
}
