import {
  Bot,
  Calendar,
  CheckSquare,
  Clock,
  Cloud,
  CloudSun,
  Code2,
  CreditCard,
  Folder,
  GitPullRequest,
  HardDrive,
  Home,
  Layers,
  Network,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Sparkles,
  Star,
  StickyNote,
  Terminal,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import {
  SINGLETON_WIDGET_TYPES,
  type WidgetType,
  type WorkspaceIconKey,
  type WorkspaceTemplate,
} from '@luypage/contracts';

export type WidgetCategory =
  | '基础组件'
  | '个人效率'
  | '基础设施'
  | '研发与 AI'
  | '自定义扩展';

export interface WidgetCatalogEntry {
  type: WidgetType;
  category: WidgetCategory;
  title: string;
  description: string;
  icon: LucideIcon;
  singleton: boolean;
}

export const WIDGET_CATALOG: readonly WidgetCatalogEntry[] = [
  {
    type: 'core.search',
    category: '基础组件',
    title: '搜索框',
    description: '多搜索引擎切换与站内收藏检索入口',
    icon: Search,
    singleton: true,
  },
  {
    type: 'core.clock',
    category: '基础组件',
    title: '时钟与问候',
    description: '当前本地时间、日期、星期与时段问候',
    icon: Clock,
    singleton: true,
  },
  {
    type: 'core.calendar',
    category: '基础组件',
    title: '日历',
    description: '月历卡片，自动标记有待办截止的日期',
    icon: Calendar,
    singleton: true,
  },
  {
    type: 'core.weather',
    category: '基础组件',
    title: '天气',
    description: '实时气温、天气状况、湿度与当日高低温',
    icon: CloudSun,
    singleton: false,
  },
  {
    type: 'efficiency.todos',
    category: '个人效率',
    title: '待办事项',
    description: '桌面直接勾选任务、回车速记，可按今日或高优先级筛选（支持多实例）',
    icon: CheckSquare,
    singleton: false,
  },
  {
    type: 'efficiency.memo',
    category: '个人效率',
    title: '备忘录',
    description: '展示最新或置顶 Markdown 笔记，支持一键速记（支持多实例）',
    icon: StickyNote,
    singleton: false,
  },
  {
    type: 'bookmarks.favorites',
    category: '个人效率',
    title: '常用收藏',
    description: '自由摆放与独立缩放图标的常用网站桌面区',
    icon: Star,
    singleton: true,
  },
  {
    type: 'bookmarks.folder',
    category: '个人效率',
    title: '收藏分组文件夹',
    description: '将任意收藏分组单独摆放在工作空间桌面（支持添加多个不同分组）',
    icon: Folder,
    singleton: false,
  },
  {
    type: 'luyca.overview',
    category: '基础设施',
    title: 'LuyCA 证书与 SSH 概览',
    description: '展示双根 PKI 健康度、有效证书/身份与临期提醒，一键跳入 12h SSH 自助签发',
    icon: ShieldCheck,
    singleton: true,
  },
  {
    type: 'nekops.overview',
    category: '基础设施',
    title: '服务器集群概览',
    description: '汇总 NekOps 在线/离线节点计数、站点探测健康度与 SSL 临期状态',
    icon: Server,
    singleton: true,
  },
  {
    type: 'nekops.node',
    category: '基础设施',
    title: '单节点实时监控卡',
    description: '绑定指定服务器节点（如 main-vps / tw-vps）展示 CPU、内存、磁盘与实时网速（可多实例）',
    icon: HardDrive,
    singleton: false,
  },
  {
    type: 'nekops.renewals',
    category: '基础设施',
    title: '财务与续费提醒',
    description: '复用 NekOps 资产台账，汇总月均固定支出并高亮即将续费的 VPS、域名与订阅',
    icon: CreditCard,
    singleton: true,
  },
  {
    type: 'cloudflare.overview',
    category: '基础设施',
    title: 'Cloudflare 域名与流量',
    description: '汇总托管域名活跃度、24h 请求量、带宽吞吐、缓存命中率与安全拦截数',
    icon: Cloud,
    singleton: true,
  },
  {
    type: 'metapi.usage',
    category: '研发与 AI',
    title: 'Metapi AI 网关用量',
    description: '实时展示 24h 模型账单、请求与 Token 趋势、首字 TTFT 及冷却渠道告警',
    icon: Bot,
    singleton: true,
  },
  {
    type: 'github.activity',
    category: '研发与 AI',
    title: 'GitHub 研发动态',
    description: '聚合待我审查的 PR、名下活跃 Issue 与重点仓库 GitHub Actions 构建状态',
    icon: GitPullRequest,
    singleton: true,
  },
  {
    type: 'custom.shortcut-group',
    category: '自定义扩展',
    title: '内外网智能快捷入口组',
    description: '为 PVE、iStoreOS、NAS、l2y 等自建服务登记双地址，桌面一键切换内网 IP / 公网域名（可多实例）',
    icon: Network,
    singleton: false,
  },
  {
    type: 'custom.http-metric',
    category: '自定义扩展',
    title: '通用 HTTP/JSON 状态卡',
    description: '绑定任意自定义 JSON 状态连接器，零代码提取并展示最多 6 项核心指标（可多实例）',
    icon: Webhook,
    singleton: false,
  },
] as const;

export function isSingletonWidget(type: WidgetType): boolean {
  return SINGLETON_WIDGET_TYPES.includes(type);
}

export const WORKSPACE_ICON_MAP: Record<WorkspaceIconKey, LucideIcon> = {
  home: Home,
  server: Server,
  code: Code2,
  bot: Bot,
  layers: Layers,
  terminal: Terminal,
  shield: Shield,
  sparkles: Sparkles,
};

export const WORKSPACE_TEMPLATE_OPTIONS: readonly {
  value: WorkspaceTemplate;
  name: string;
  icon: WorkspaceIconKey;
  description: string;
}[] = [
  {
    value: 'daily',
    name: '日常',
    icon: 'home',
    description: '搜索、时钟、日历、天气、常用网站、今日待办与备忘录',
  },
  {
    value: 'ops',
    name: '运维',
    icon: 'server',
    description: '服务器集群、LuyCA 证书、资产续费提醒、高优运维巡检与排障笔记',
  },
  {
    value: 'dev',
    name: '开发',
    icon: 'code',
    description: 'GitHub 研发动态与 CI、开发任务清单、技术草稿备忘与常用研发站点',
  },
  {
    value: 'ai',
    name: 'AI',
    icon: 'bot',
    description: 'Metapi AI 网关消费统计、AI 平台常用入口与 Prompt / 模型配置笔记',
  },
  {
    value: 'blank',
    name: '空白空间',
    icon: 'layers',
    description: '仅保留搜索框，从组件中心自由挑选拼装',
  },
];
