// Trove AI data types adapted to the local Android catalog.
export interface Tag {
  id: string;
  name: string;
  is_ai_generated: boolean;
}

export interface Article {
  id: string;
  title: string;
  url: string;
  content_type: 'article' | 'note';
  source_platform: string;
  author: string;
  summary: string;
  body_length: number;
  reflection: string;
  images: string[];
  status: 'unread' | 'reading' | 'completed' | 'archived';
  fetch_status: 'completed' | 'pending' | 'failed' | 'partial';
  fetch_error: string;
  ai_status: 'none' | 'done' | 'pending' | 'failed';
  ai_error: string;
  is_favorited: boolean;
  tags: Tag[];
  manual_tags: string[];
  created_at: string;
  updated_at: string;
}

export interface ArticleDetail extends Article {
  clean_content: string;
  hidden_tags: string[];
  suggested_tags: string[];
  word_count: number;
  reading_time: number;
  key_points: string[];
  highlights: string[];
  previous_status: Article['status'];
}

export type Relation = 'related' | 'extends' | 'prerequisite' | 'contradicts';
export interface KnowledgeEdge {
  id: string;
  source: string;
  target: string;
  relation_type: Relation;
  origin: 'manual' | 'local' | 'ai';
  relation_desc?: string;
  weight: number;
}

export interface GraphNode {
  id: string;
  title: string;
  summary?: string;
  tags: string[];
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: KnowledgeEdge[];
}

export interface InsightRef {
  id: string;
  title: string;
}
export interface SurprisingLink {
  source: InsightRef;
  target: InsightRef;
  score: number;
  cross_community: boolean;
}
export interface GraphCommunity {
  id: number;
  label: string;
  size: number;
  sample_titles: string[];
}
export interface GraphHub {
  id: string;
  title: string;
  degree: number;
  weighted_degree: number;
}
export interface GraphInsights {
  empty: boolean;
  stats: { articles: number; edges: number; communities: number; orphans: number };
  communities: GraphCommunity[];
  hubs: GraphHub[];
  surprising_links: SurprisingLink[];
  gaps: {
    orphans: InsightRef[];
    orphan_count: number;
    small_topics: { label: string; size: number; sample_titles: string[] }[];
  };
}

export interface Snapshot {
  items: Article[];
  edges: KnowledgeEdge[];
  redirects?: Record<string, string>;
}
export interface DeviceConfig {
  base: string;
  model: string;
  hasKey: boolean;
  autoAi: boolean;
  offline: boolean;
  reminder: boolean;
  notifications: boolean;
  version: string;
}
export interface Citation {
  idx: number;
  id: string;
  title: string;
}
export interface ReviewContent {
  text: string;
  citations: Citation[];
  sample_count: number;
}
export interface Review extends ReviewContent {
  period: number;
  start: string;
  end: string;
  article_count: number;
  previous_count: number;
  active_days: number;
  read_count: number;
  link_count: number;
  ids: string[];
  pick: string;
  days: { date: string; count: number }[];
  sources: Record<string, number>;
  topics: { tag: string; count: number; previous: number; ids: string[] }[];
  saved: (ReviewContent & { generated_at: string }) | null;
}
export interface Incoming {
  text: string;
  title: string;
  images: string[];
}
export type Capture = Partial<Incoming> & { mode?: 'link' | 'note' | 'image'; edit?: ArticleDetail };
export type Tab = 'home' | 'threads' | 'graph' | 'review';
export type Route =
  | { page: 'read'; id: string }
  | { page: 'tag'; tag: string; within?: string[]; title?: string }
  | { page: 'settings' | 'search' | 'model' | 'licenses' }
  | { page: 'network'; id: string };
