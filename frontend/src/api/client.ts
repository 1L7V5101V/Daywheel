import { QueryClient } from '@tanstack/react-query';
export type ApiTransport = (url: string, init: RequestInit) => Promise<Response>;
const defaultTransport: ApiTransport = (url, init) => fetch(url, init);
let apiTransport = defaultTransport;
export function setApiTransport(transport: ApiTransport) { apiTransport = transport; }
export function resetApiTransport() { apiTransport = defaultTransport; }
export class ApiError extends Error { constructor(public status: number, message: string, public detail?: Record<string, unknown>) { super(message); } }
const messages: Record<string, string> = { 'Invalid credentials': '用户名或密码错误。', 'Account temporarily locked': '账号已临时锁定，请稍后重试。', 'Invalid verification code': '验证码错误，请输入验证器当前显示的六位数字。', 'Invalid or expired challenge': '验证步骤已过期，请返回重新登录。', 'Invalid challenge': '验证已失效，请返回重新登录。', 'Invalid password': '当前密码错误。', 'Invalid password or verification code': '密码或验证码错误。', 'TOTP already enabled': '两步验证已经启用，请刷新页面。' };
export async function http<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
 let response: Response;
 try { response = await apiTransport('/api/v1' + path, { method, credentials: 'include', cache: 'no-store', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); }
 catch { throw new ApiError(0, method === 'GET' ? '无法连接服务器，请检查网络后重试。' : '未保存：连接中断，请检查网络并刷新确认结果。'); }
 if (!response.ok) {
 const data = await response.json().catch(() => ({})) as { detail?: unknown };
 const detail = typeof data.detail === 'string' ? data.detail : '';
 const structured = data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail) ? data.detail as Record<string, unknown> : undefined;
 const conflictMessages: Record<string,string> = { FIRST_RECORD_NOT_STARTED:'先单击一个活动开始记录', PLACEHOLDER_ACTIVE: structured?.available_at ? new Date(String(structured.available_at)).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})+' 后可继续记录' : '占位期结束后可继续记录', RECORD_OVERLAP:'与已有记录重叠，请缩小时间范围', SQUEEZE_DELETE_CONFIRM_REQUIRED:'此调整会删除相邻记录，请确认', INVALID_TIME_RANGE:'时间超出可用范围，结束时间须晚于开始且不晚于当前时刻', INVALID_SELECTION:'请选择活动或未记录', CATEGORY_ARCHIVED:'所属大类已归档，请先恢复或选择其他大类', NOT_FOUND:'记录或分类已不存在，请刷新后重试', INVALID_DISPLAY_ORDER:'活动排序包含重复项目，请刷新后重试' };
 const message = (structured ? conflictMessages[String(structured.code)] ?? String(structured.message ?? '操作失败') : undefined) ?? messages[detail] ?? (response.status === 422 ? (path.startsWith('/timewheel') ? '输入格式不正确，请检查活动与起止时间。' : '输入格式不正确，请检查时区、密码长度或过期时间。') : response.status === 403 ? '操作被拒绝，账号可能已经初始化或当前会话无权访问。' : response.status === 401 ? '登录已过期，请重新登录。' : '请求失败，请稍后重试。');
 if (response.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/login') && !['/auth/password','/auth/totp/enable','/auth/totp/disable'].includes(path)) window.dispatchEvent(new Event('daywheel:unauthorized'));
 throw new ApiError(response.status, (method === 'GET' ? '' : '未保存：') + message, structured);
 }
 if (response.status === 204) return undefined as T;
 return response.json() as Promise<T>;
}
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 }, mutations: { retry: false } } });
