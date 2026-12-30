export type MemoryKind = "preference" | "decision" | "convention" | "pitfall" | "todo";

export interface MemoryRevision {
  timestamp: number;
  action: string;
  previous_title: string;
  previous_content: string;
  source_session_id?: string | null;
}

export interface Memory {
  id: string;
  kind: MemoryKind;
  title: string;
  content: string;
  project: string;
  tags: string[];
  status: "active" | "superseded";
  superseded_by?: string | null;
  supersedes?: string | null;
  source_session_id?: string | null;
  created_at: number;
  updated_at: number;
  history: MemoryRevision[];
}

export interface MemoryHit {
  memory: Memory;
  score: number;
}

export interface Session {
  id: string;
  project: string;
  cwd: string;
  title: string;
  summary: string;
  status: string;
  started_at: number;
  updated_at: number;
  ended_at?: number | null;
  message_count: number;
}

export interface SessionHit {
  session: Session;
  score: number;
}

export interface Message {
  id: string;
  session_id: string;
  role: "user" | "assistant" | string;
  content: string;
  external_id?: string | null;
  created_at: number;
}

export interface MemoryDetail {
  memory: Memory;
  source_session?: Session | null;
  source_messages: Message[];
  superseded_by_memory?: Memory | null;
  supersedes_memory?: Memory | null;
}

export interface SessionDetail {
  session: Session;
  messages: Message[];
  memories: Memory[];
}

export interface HealthInfo {
  status: string;
  name: string;
  version: string;
  port: number;
  search_mode: string;
  llm: {
    base_url: string;
    model: string;
    api_key_masked: string;
    max_tokens: number;
  };
  counts: {
    memories_active: number;
    memories_superseded: number;
    sessions: number;
    pending_jobs: number;
  };
}

export interface ProjectItem {
  name: string;
  count: number;
}
