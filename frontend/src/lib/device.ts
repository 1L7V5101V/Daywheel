function summarizeAgent(agent: string): string {
 const browser = /Edg(?:e|A|iOS)?\//i.test(agent) ? 'Edge'
  : /(?:OPR|Opera)\//i.test(agent) ? 'Opera'
  : /(?:Firefox|FxiOS)\//i.test(agent) ? 'Firefox'
  : /(?:Chrome|CriOS)\//i.test(agent) ? 'Chrome'
  : /Safari\//i.test(agent) ? 'Safari' : '';
 const os = /iPhone|iPad|iPod/i.test(agent) || /Macintosh.*Mobile/i.test(agent) ? 'iOS'
  : /Android/i.test(agent) ? 'Android' : /Windows/i.test(agent) ? 'Windows'
  : /Macintosh|Mac OS X/i.test(agent) ? 'macOS'
  : /CrOS/i.test(agent) ? 'ChromeOS' : /Linux/i.test(agent) ? 'Linux' : '';
 return [browser, os].filter(Boolean).join(' · ');
}
function truncate(value: string): string { return value.length > 60 ? value.slice(0, 59) + '…' : value; }
export function deviceDisplay(deviceName: string, userAgent: string): { title: string; subtitle?: string } {
 const name = deviceName.trim();
 const agent = userAgent.trim();
 const summary = summarizeAgent(agent || name);
 const nameIsAgent = /Mozilla\/|AppleWebKit\/|Gecko\/|(?:Chrome|Safari|Firefox|Edg|OPR)\//i.test(name);
 const title = name && !nameIsAgent ? truncate(name) : summary || truncate(name) || '浏览器设备';
 // Only a concise parsed description adds useful context to a custom device name.
 const subtitle = summary && summary.toLowerCase() !== title.toLowerCase() && !nameIsAgent && name ? summary : undefined;
 return { title, subtitle };
}
