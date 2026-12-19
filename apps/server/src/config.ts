import 'dotenv/config';

export interface ServerConfig {
  port: number;
  host: string;
  jwtSecret: string;
  dbPath: string;
  llmMode: 'external' | 'rule-engine';
  searchEnabled: boolean;
  amapEnabled: boolean;
  wsHeartbeatMs: number;
}

export function loadServerConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const portRaw = Number(process.env.PORT ?? '4000');
  const port = Number.isFinite(portRaw) && portRaw >= 0 ? portRaw : 4000;
  const host = process.env.HOST?.trim() || '0.0.0.0';
  const jwtSecret = (overrides.jwtSecret ?? process.env.JWT_SECRET)?.trim();
  if (!jwtSecret || jwtSecret === 'agree-then-go-dev-secret-change-in-production') {
    throw new Error('请在 apps/server/.env 中配置独立的随机 JWT_SECRET，参见 README.md');
  }
  const dbPath = process.env.DB_PATH?.trim() || './data/agree-then-go.db';

  const hasLlmKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim() || process.env.LLM_API_KEY?.trim());
  const searchEnabled = Boolean(process.env.TAVILY_API_KEY?.trim());
  const amapEnabled = Boolean(process.env.AMAP_WEB_SERVICE_KEY?.trim());

  return {
    port,
    host,
    dbPath,
    llmMode: hasLlmKey ? 'external' : 'rule-engine',
    searchEnabled,
    amapEnabled,
    wsHeartbeatMs: 25_000,
    ...overrides,
    jwtSecret,
  };
}
