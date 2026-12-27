import {
  Bot,
  Calendar,
  CheckSquare,
  Clock,
  CloudSun,
  Code2,
  Folder,
  Home,
  Layers,
  Search,
  Server,
  Shield,
  Sparkles,
  Star,
  StickyNote,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import {
  SINGLETON_WIDGET_TYPES,
  type WidgetType,
  type WorkspaceIconKey,
  type WorkspaceTemplate,
} from '@luypage/contracts';

export interface WidgetCatalogEntry {
  type: WidgetType;
  category: '基础组件' | '个人效率';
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
    description: '时钟、高优运维待办巡检、置顶排障笔记与运维常用入口',
  },
  {
    value: 'dev',
    name: '开发',
    icon: 'code',
    description: '开发任务清单、技术草稿备忘与常用研发站点',
  },
  {
    value: 'ai',
    name: 'AI',
    icon: 'bot',
    description: 'AI 平台常用入口与 Prompt / 模型配置笔记',
  },
  {
    value: 'blank',
    name: '空白空间',
    icon: 'layers',
    description: '仅保留搜索框，从组件中心自由挑选拼装',
  },
];
